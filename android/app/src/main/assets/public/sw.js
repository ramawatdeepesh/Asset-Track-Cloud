/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-afac4cd2'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "terms-of-use.html",
    "revision": "69b70b857850eb9e46de9343d1100275"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "6905e4446917d2b6af9e87472e455cfb"
  }, {
    "url": "pwa-512x512.png",
    "revision": "bf55ab383be875acfc206a1944f2bc8c"
  }, {
    "url": "pwa-192x192.png",
    "revision": "bc8fba61a80337ecb64b0d2a05396b95"
  }, {
    "url": "privacy-policy.html",
    "revision": "cf43f57950dd192db57b36e1fbb3369d"
  }, {
    "url": "index.html",
    "revision": "974c4d9f2dda331f731e039e2a2b9197"
  }, {
    "url": "icon.svg",
    "revision": "5d3f7beaa2418a4956a3f99996935032"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "b86ac269391421fc007ae0d780e8cb6c"
  }, {
    "url": "assets/web-Okx3N__p.js",
    "revision": null
  }, {
    "url": "assets/web-D2skgDct.js",
    "revision": null
  }, {
    "url": "assets/web-C6ie7n53.js",
    "revision": null
  }, {
    "url": "assets/purify.es-Dzkdzyfv.js",
    "revision": null
  }, {
    "url": "assets/prop_bengaluru_indiranagar_1794744185468-DkWAMNQM.jpg",
    "revision": null
  }, {
    "url": "assets/main-XPVWnz7N.css",
    "revision": null
  }, {
    "url": "assets/main-IxfQyruK.js",
    "revision": null
  }, {
    "url": "assets/index.es-cnQFzdOT.js",
    "revision": null
  }, {
    "url": "assets/html2canvas-CepMAnip.js",
    "revision": null
  }, {
    "url": "assets/esm-mKEIsH4x.js",
    "revision": null
  }, {
    "url": "assets/aistudio/image_fa9a4989.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_f7df7dc5.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_f049371b.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_eb9830d9.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_e84a17c8.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_dabebdbe.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_95664793.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_92048fc5.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_8a83bae8.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_7e8b27a6.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_4d64a67f.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_4208522c.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_2fcb528d.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_283444c2.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_240bddc9.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_0936fb58.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_083aa2dc.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_0159e9bf.png",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "b86ac269391421fc007ae0d780e8cb6c"
  }, {
    "url": "icon.svg",
    "revision": "5d3f7beaa2418a4956a3f99996935032"
  }, {
    "url": "pwa-192x192.png",
    "revision": "bc8fba61a80337ecb64b0d2a05396b95"
  }, {
    "url": "pwa-512x512.png",
    "revision": "bf55ab383be875acfc206a1944f2bc8c"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "6905e4446917d2b6af9e87472e455cfb"
  }, {
    "url": "manifest.webmanifest",
    "revision": "94bbdcfeed39c333c2adf38bee7ed6f5"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html"), {
    denylist: [/^\/api/]
  }));
  workbox.registerRoute(/^https:\/\/fonts\.googleapis\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "google-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/fonts\.gstatic\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "gstatic-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');

}));
