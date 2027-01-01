import numpy as np
import torch

from networks.RRDBNet import Upscaler as ESRGANNet
from networks.aura_sr import Upscaler as GigaGANNet, upscale_4x, upscale_4x_overlapped
from utils.utils import tile_process


class UpscalingStrategy:
    def __init__(self, config):
        self.config = config
        self.device = config.device
        self.model = None

    def upscale(self, image, factor):
        raise NotImplementedError


class ESRGANStrategy(UpscalingStrategy):
    def __init__(self, config):
        super().__init__(config)
        self.use_fp16 = self.device in ('mps', 'cuda')
        self.dtype = torch.float16 if self.use_fp16 else torch.float32
        self.model = ESRGANNet().to(self.device)
        self.load_weights(config.upscaler_path)
        self.model.to(device=self.device, dtype=self.dtype)
        self.model.eval()
        self.params = config.esrgan

    def load_weights(self, path):
        try:
            model_or_chkpt = torch.load(path, map_location=self.device, weights_only=False)
            self.model.generator = model_or_chkpt
            print(f"[+] Loaded ESRGAN weights  from {path}")
        except Exception as e:
            print(f"[-] Failed to load ESRGAN weights: {e}")

    def upscale_tensor(self, inp, factor):
        with torch.inference_mode():
            inp = inp.to(device=self.device, dtype=self.dtype)
            if self.params.tile_size > 0:
                result = tile_process(
                    self.model,
                    inp,
                    factor,
                    self.params.tile_size,
                    self.params.tile_pad
                )
            else:
                try:
                    result = self.model(inp)
                except RuntimeError:
                    # Fallback to large tiles if a huge page ever hits memory limits
                    result = tile_process(self.model, inp, factor, 512, self.params.tile_pad)

            result = (result.squeeze(0).float().clamp_(0, 1) * 255.0).round().to(torch.uint8)
            result = result.permute(1, 2, 0).cpu().numpy()

        return result

    def upscale(self, image, factor):
        with torch.inference_mode():
            img_tensor = torch.from_numpy(np.ascontiguousarray(image)).to(device=self.device, dtype=self.dtype)
            if image.dtype == np.uint8:
                img_tensor.div_(255.0)
            inp = img_tensor.permute(2, 0, 1).unsqueeze(0)
        return self.upscale_tensor(inp, factor)


class GigaGANStrategy(UpscalingStrategy):
    def __init__(self, config):
        super().__init__(config)
        self.model = GigaGANNet().to(self.device)
        self.load_weights(config.upscaler_path)
        self.model.eval()
        self.params = config.gigagan
        print(f"[*] GigaGAN Config: Batch={self.params.batch_size}, Overlap={self.params.use_overlap}")

    def load_weights(self, path):
        try:
            checkpoint = torch.load(path, map_location=self.device, weights_only=False)
            if 'state_dict' in checkpoint:
                sd = checkpoint['state_dict']
                new_sd = {k.replace('model.', '').replace('generator.', ''): v for k, v in sd.items()}
                self.model.generator.load_state_dict(new_sd, strict=False)
            else:
                self.model.generator.load_state_dict(checkpoint, strict=False)
            print(f"[+] GigaGAN weights loaded from {path}")
        except Exception as e:
            print(f"[-] Failed to load GigaGAN weights: {e}")

    def upscale(self, image, factor):
        if factor != 4:
            print(f"[-] Warning: GigaGAN is natively 4x. Requested {factor}x.")

        try:
            req_size = self.model.generator.input_image_size
        except AttributeError:
            req_size = 64

        with torch.no_grad():
            if self.params.use_overlap:
                result = upscale_4x_overlapped(
                    image,
                    self.model,
                    input_image_size=req_size,
                    max_batch_size=self.params.batch_size
                )
            else:
                result = upscale_4x(
                    image,
                    self.model,
                    input_image_size=req_size,
                    max_batch_size=self.params.batch_size
                )

        if result.dtype != np.uint8:
            result = (result).clip(0, 255).astype(np.uint8)

        return result

class MangaUpscaler:
    def __init__(self, config):
        if config.device == 'cuda' and not torch.cuda.is_available():
            print("[-] CUDA not available, using CPU.")
            config.device = 'cpu'

        if config.upscaler_type == 'GigaGAN':
            self.strategy = GigaGANStrategy(config)
        elif config.upscaler_type == 'ESRGAN':
            self.strategy = ESRGANStrategy(config)
        else:
            raise Exception('Invalid upscaler type')

    def upscale(self, image, factor):
        if image.shape[2] == 4:
            image = image[:, :, :3]

        return self.strategy.upscale(image, factor)

    def upscale_tensor(self, tensor, factor):
        if hasattr(self.strategy, 'upscale_tensor'):
            return self.strategy.upscale_tensor(tensor, factor)
        return None