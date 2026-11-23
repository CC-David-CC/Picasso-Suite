// SPDX-License-Identifier: GPL-3.0-or-later

const host = window.frameElement?.picassoWorkspace;
if (host) {
  globalThis.picassoWorkspace = {
    ...host,
    pickMedia: async () => host.pickMedia(),
    pickProject: async () => host.pickProject(),
    saveProject: async (...args) => host.saveProject(...args),
    videoFrame: async (...args) => host.videoFrame(...args),
  };
}
try {
  const bindings = await import('./picasso-suite.js');
  await bindings.default();
} catch (error) {
  const message = 'Picasso Suite could not start. ' + (error.message || String(error));
  document.getElementById('loading')?.replaceChildren(message);
  host?.status(message);
}
