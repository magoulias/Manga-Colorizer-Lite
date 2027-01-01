import torch
import numpy as np
from torchvision.transforms import ToTensor

from networks.alac_gan import Colorizer as AlacGANGenerator
from networks.cycle_gan import CycleGANGenerator
from utils.utils import resize_pad, tile_process


class ColorizationStrategy:
    def __init__(self, config):
        self.config = config
        self.device = config.device
        self.model = None

    def load_weights(self, path):
        raise NotImplementedError

    def process_image(self, image, size):
        raise NotImplementedError


class AlacGANStrategy(ColorizationStrategy):
    def __init__(self, config):
        super().__init__(config)
        self.use_fp16 = self.device in ('mps', 'cuda')
        self.dtype = torch.float16 if self.use_fp16 else torch.float32
        self.model = AlacGANGenerator().to(self.device)
        self.load_weights(config.colorizer_path)
        self.model.to(device=self.device, dtype=self.dtype)
        self.model.eval()
        self.params = config.alacgan

    def load_weights(self, path):
        try:
            state_dict = torch.load(path, map_location=self.device, weights_only=False)
            if 'module' in list(state_dict.keys())[0]:
                state_dict = {k.replace('module.', ''): v for k, v in state_dict.items()}
            self.model.generator.load_state_dict(state_dict)
            print(f"[+] Loaded AlacGAN weights from {path}")
        except Exception as e:
            print(f"[-] Failed to load AlacGAN weights: {e}")

    def process_image_tensor(self, image, size):
        target_size = size if size > 0 else self.params.image_size
        if target_size % 32 != 0: target_size = (target_size // 32) * 32

        processed_img, pad = resize_pad(image, target_size)

        with torch.inference_mode():
            img_tensor = torch.from_numpy(np.ascontiguousarray(processed_img)).permute(2, 0, 1).unsqueeze(0).to(device=self.device, dtype=self.dtype)
            if processed_img.dtype == np.uint8:
                img_tensor.div_(255.0)
            hint = torch.zeros(1, 4, img_tensor.shape[2], img_tensor.shape[3], device=self.device, dtype=self.dtype)
            model_input = torch.cat([img_tensor, hint], 1)

            if self.params.tile_size > 0:
                fake_color = tile_process(
                    self.model, model_input, 1,
                    self.params.tile_size, self.params.tile_pad
                )
            else:
                fake_color, _ = self.model(model_input)

            # Stay on GPU in [0, 1] NCHW for zero-copy handoff to ESRGAN
            result = (fake_color * 0.5 + 0.5).clamp_(0, 1)
            if pad[0] != 0: result = result[:, :, :-pad[0], :]
            if pad[1] != 0: result = result[:, :, :, :-pad[1]]

        return result

    def process_image(self, image, size):
        result = self.process_image_tensor(image, size)
        return (result[0].float().permute(1, 2, 0) * 255.0).to(torch.uint8).cpu().numpy()


class CycleGANStrategy(ColorizationStrategy):
    def __init__(self, config):
        super().__init__(config)
        self.use_fp16 = self.device in ('mps', 'cuda')
        self.dtype = torch.float16 if self.use_fp16 else torch.float32
        self.model = CycleGANGenerator(input_nc=3, output_nc=3, ngf=64).to(self.device)
        self.load_weights(config.colorizer_path)
        self.model.to(device=self.device, dtype=self.dtype)
        self.model.train()
        self.params = config.cyclegan

    def load_weights(self, path):
        try:
            checkpoint = torch.load(path, map_location=self.device, weights_only=False)
            if isinstance(checkpoint, dict) and 'state_dict' in checkpoint:
                sd = checkpoint['state_dict']
            elif isinstance(checkpoint, dict) and 'model' in checkpoint:
                sd = checkpoint['model']
            elif isinstance(checkpoint, dict):
                sd = checkpoint
            else:
                sd = checkpoint.state_dict()
            self.model.load_state_dict(sd, strict=True)
            print(f"[+] Loaded CycleGAN weights from {path}")
        except Exception as e:
            print(f"[-] Failed to load CycleGAN weights: {e}")

    def process_image(self, image, size):
        target_size = size if size > 0 else self.params.image_size
        if target_size % 4 != 0: target_size = (target_size // 4) * 4

        processed_img, pad = resize_pad(image, target_size)

        with torch.inference_mode():
            img_tensor = ToTensor()(processed_img).unsqueeze(0).to(device=self.device, dtype=self.dtype)
            img_tensor = (img_tensor - 0.5) / 0.5

            if img_tensor.shape[1] == 1:
                img_tensor = img_tensor.repeat(1, 3, 1, 1)

            if self.params.tile_size > 0:
                fake_color = tile_process(
                    self.model, img_tensor, 1,
                    self.params.tile_size, self.params.tile_pad
                )
            else:
                fake_color = self.model(img_tensor)

            result = fake_color[0].float().permute(1, 2, 0) * 0.5 + 0.5
            if pad[0] != 0: result = result[:-pad[0]]
            if pad[1] != 0: result = result[:, :-pad[1]]
            result = (result.clamp_(0, 1) * 255.0).to(torch.uint8).cpu().numpy()

        return result


class MangaColorizator:
    def __init__(self, config):
        if config.device == 'cuda' and not torch.cuda.is_available():
            print("[-] CUDA not available, using CPU.")
            config.device = 'cpu'

        self.config = config
        self.current_image = None
        self.current_size = 576

        if config.colorizer_type == 'CycleGAN':
            self.strategy = CycleGANStrategy(config)
        elif config.colorizer_type == 'AlacGAN':
            self.strategy = AlacGANStrategy(config)
        else:
            raise Exception('Invalid colorizer type')

    def set_image(self, image, size=0):
        self.current_image = image
        self.current_size = size

    def colorize(self):
        if self.current_image is None:
            raise RuntimeError("Image not set. Call set_image() first.")

        return self.strategy.process_image(self.current_image, self.current_size)

    def colorize_tensor(self):
        if self.current_image is None:
            raise RuntimeError("Image not set. Call set_image() first.")
        if hasattr(self.strategy, 'process_image_tensor'):
            return self.strategy.process_image_tensor(self.current_image, self.current_size)
        return None