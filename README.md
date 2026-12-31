# SiteStrata

A browser extension for Chrome and Edge. It detects what a website is built with and shows the evidence and the confidence in percent for every finding. The number of findings is displayed on the toolbar icon.

Everything runs locally in the browser. There is no server and no data is sent anywhere. Results are kept in memory only and disappear when the browser is closed. Of cookies, only the name is read.

## Installation

1. Open `chrome://extensions` (in Edge `edge://extensions`)
2. Turn on developer mode
3. Choose "Load unpacked" and select the `extension` folder

Reload tabs that were already open once. Only then are the HTTP headers known.

## How the confidence is calculated

Every signature has a weight: how certain the technology would be if this were the only evidence. The weights are estimates, not measured hit rates.

- Only the strongest evidence per kind counts (header, loaded file, JavaScript variable and so on).
- Different kinds reinforce each other: 60% and 50% add up to 80%.
- One finding can imply others, for example React from Next.js.
- Signatures not yet confirmed by a real site or documentation reach 80% at most.
- Nothing is shown below 40%, and the confidence never exceeds 99%.

| Level | Confidence |
|---|---|
| Certain | 90% and above |
| Likely | 65 to 89% |
| Possible | 40 to 64% |

## Adding a technology

Add an entry to the matching file in `extension/rules/`. The format is described at the top of `extension/rules.js`. Then run:

```
npm install
npm run icons   # only for a new icon
npm test
```

## Structure

| File | Purpose |
|---|---|
| `extension/rules.js` | format, weights and categories |
| `extension/rules/*.js` | signatures, grouped by topic |
| `extension/collect.js` | reads signals from the page |
| `extension/engine.js` | turns signals into evidence and percentages |
| `extension/background.js` | HTTP headers, scan timing, counter on the icon |
| `extension/network-lookup.js` | maps the server IP to a hosting provider locally, data in `networks.js` (`npm run networks`) |
| `extension/popup.*` | user interface, including the hosting line at the top |

## Icons

`npm run icons` builds `extension/icons.js`. Sources, in this order:

1. free collections: [simple-icons](https://github.com/simple-icons/simple-icons) and [gilbarbara/logos](https://github.com/gilbarbara/logos) (CC0), [devicon](https://github.com/devicons/devicon) (MIT)
2. the vendor's website icon, fetched once with `python scripts/fetch-favicons.py`
3. a neutral symbol from [Lucide](https://github.com/lucide-icons/lucide) (ISC)

All icons ship with the extension, nothing is loaded while browsing. Trademarks and logos belong to their respective owners and are used for identification only. License texts: `extension/icons/LICENSES.txt`.
