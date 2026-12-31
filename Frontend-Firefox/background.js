var websites = [];

// "host" or "host/path": allowed when the page host is that host (or a subdomain) and the path starts with the prefix.
const siteMatches = (entry, url) => {
    try {
        const u = new URL(url), [h, ...p] = entry.trim().split("/");
        return !!h && (u.hostname === h || u.hostname.endsWith("." + h)) && u.pathname.startsWith("/" + p.join("/"));
    } catch { return false; }
};
const isAllowed = (url) => !!url && websites.some((e) => siteMatches(e, url));

const setWebsitesFromString = ((str) => {
    websites = (str || "").split(/[\n,\s]+/).filter(Boolean);  // an empty list must match nothing
});

browser.runtime.onInstalled.addListener(({reason}) => {
    if (reason === 'install') {
    browser.tabs.create({
        url: "welcome.html"
    });
}
});

const injectContent = ((tab) => {
    if (tab?.url?.startsWith("http") || tab?.url?.startsWith("file")) try {
        console.log("Injecting in", tab.url);
        browser.scripting.executeScript({
            target: {tabId: tab.id, allFrames: false},
            files: ["contentScript.js"]
        })
    } catch {
        console.log("Unable to inject in", tab.url);
    }
});

const injectIfMatches = ((tab) => {
    if (isAllowed(tab?.url)) injectContent(tab);
});

const injectInWebsites = (() => {
    if (websites?.length > 0)
        browser.tabs.query({url: websites.flatMap(e => { const h = e.split("/")[0]; return ['*://' + h + '/*', '*://*.' + h + '/*']; })}, (tabs) => {
            tabs.forEach(tab => { injectIfMatches(tab) });
        });
});

const injectInCurrentTab = (() => {
    browser.tabs.query({currentWindow: true, active: true}, (tabs) => {
        if (isAllowed(tabs[0]?.url)) injectContent(tabs[0]);  // never on a site the user hasn't enabled
    })
})
async function storageChangeListener(changes, area) {
    if (area === 'local') {
        if (changes?.websites) {
            setWebsitesFromString(changes.websites.newValue);
            injectInWebsites();
        }
        if (changes?.currentTab?.newValue) {
            injectInCurrentTab();
            browser.storage.local.set({ currentTab: false }); 
        }
    }
};

browser.storage.onChanged.addListener(storageChangeListener);

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    console.log("tabs.onUpdated", tab.url, JSON.stringify(changeInfo));
    if (changeInfo.url) injectIfMatches(tab);
});
browser.tabs.onCreated.addListener((tab) => {
    console.log("tabs.onCreated", tab.url);
    injectIfMatches(tab);
});

async function initWebsitesAndTabs() {
    return browser.storage.local.get("websites", (result) => {
        console.log('initState', JSON.stringify(result));
        setWebsitesFromString(result.websites);
        console.log('websites', websites);
        injectInWebsites();
    });
};

initWebsitesAndTabs();
