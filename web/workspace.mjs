// SPDX-License-Identifier: GPL-3.0-or-later

const images = ['.png', '.jpg', '.jpeg'];
const videos = ['.mp4', '.m4v', '.mov', '.webm', '.mkv'];
const revision = /^[a-f0-9]{64}$/;
const invalid = /[\\/:\u0000-\u001f]/;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

function leaf(value) {
  if (typeof value !== 'string' || !value || value === '.' || value === '..' || invalid.test(value)) {
    throw Error('Choose a name without slashes.');
  }
  return value;
}

function pathOf(raw, allowRoot = false) {
  if (typeof raw !== 'string') throw Error('Choose a path in My files.');
  const path = raw.replace(/^(?:webos:)?\//, '');
  if (allowRoot && path === '') return path;
  path.split('/').forEach(leaf);
  if (path === '.app' || path.startsWith('.app/')) throw Error('Choose a folder outside app settings.');
  return path;
}

const baseName = path => path.split('/').at(-1);
const hasExtension = (path, extensions) => extensions.some(ext => path.toLowerCase().endsWith(ext));
const mediaKey = path => 'webos:/' + path;

function awaitMedia(video, event, signal) {
  return new Promise((resolve, reject) => {
    const done = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    const listeners = new AbortController();
    function finish(error) {
      listeners.abort();
      if (error) reject(error);
      else resolve();
    }
    if (done.aborted) return finish(done.reason);
    done.addEventListener('abort', () => finish(done.reason), {signal: listeners.signal});
    video.addEventListener(event, () => finish(), {once: true, signal: listeners.signal});
    video.addEventListener('error', () => finish(Error('This browser could not decode the video.')), {once: true, signal: listeners.signal});
  });
}

function prepareVideo(blob, signal) {
  // This element belongs to the Desktop document and uses its existing local-media policy.
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(blob);
  const ready = awaitMedia(video, 'loadeddata', signal);
  video.src = url;
  const dispose = () => {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  };
  return {video, ready, dispose, pending: Promise.resolve()};
}

export function mount(host) {
  const owner = host.storage.workspaceOwner();
  const session = host.session();
  const abort = new AbortController();
  const {signal} = abort;
  const element = document.createElement('section');
  element.className = 'window-content picasso-workspace';
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = new URL('./workspace.css', import.meta.url).href;
  const pages = document.createElement('nav');
  pages.setAttribute('aria-label', 'Picasso Suite pages');
  const frame = document.createElement('iframe');
  frame.title = 'Picasso Suite editor';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = 'Starting Picasso Suite…';
  element.append(style, pages, frame, status);
  const media = new Map();
  const opened = new Map();
  let context, releaseWriter, pageAction;
  let dirty = false, writing = false, transferring = false;
  let pending = Promise.resolve();

  const tools = [['media', 'Library'], ['photo', 'Photo'], ['cut', 'Cut'], ['edit', 'Timeline'],
    ['fusion', 'Effects'], ['color', 'Grade'], ['audio', 'Sound'], ['deliver', 'Output']];
  for (const [id, label] of tools) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.dataset.page = id;
    button.addEventListener('click', () => { pageAction?.(id); frame.focus(); });
    pages.append(button);
  }
  const source = document.createElement('a');
  source.textContent = 'Source';
  source.href = new URL('./legal/picasso-browser-source.tar.gz', import.meta.url).href;
  source.download = '';
  pages.append(source);

  function workspace() {
    if (signal.aborted || owner !== host.storage.workspaceOwner() || session !== host.session() || !context?.valid()) {
      throw new DOMException('This Files workspace ended.', 'AbortError');
    }
    if (transferring) throw Error('Files are being transferred.');
    return context.files;
  }

  async function read(path, expected) {
    const file = await workspace().read(path, {signal});
    workspace();
    if (!revision.test(file.sha256)) throw Error('Files returned an invalid revision.');
    if (expected !== undefined && file.sha256 !== expected) throw Error(baseName(path) + ' changed in Files.');
    return file;
  }

  async function loadMedia(path, expected) {
    path = pathOf(path);
    const key = mediaKey(path);
    const existing = media.get(key);
    if (existing) {
      const current = await workspace().version(path, {signal});
      workspace();
      if (current.sha256 === existing.sha256 && (expected === undefined || existing.sha256 === expected)) return existing;
      throw Error(baseName(path) + ' is already open with a different revision. Close and reopen the editor to use the current file.');
    }
    const file = await read(path, expected);
    const entry = {path, sha256: file.sha256, lanes: new Map()};
    if (hasExtension(path, videos)) {
      entry.blob = new Blob([file.data]);
      const main = prepareVideo(entry.blob, signal);
      try {
        await main.ready;
        workspace();
        if (!Number.isFinite(main.video.duration) || main.video.duration <= 0 || !main.video.videoWidth || !main.video.videoHeight) {
          throw Error('This video has no usable picture or duration.');
        }
      } catch (error) {
        main.dispose();
        throw error;
      }
      entry.duration = main.video.duration;
      entry.lanes.set('timeline', main);
    } else if (hasExtension(path, images)) {
      entry.bytes = file.data;
    } else {
      throw Error('Choose an image or a video file.');
    }
    media.set(key, entry);
    return entry;
  }

  async function pick(extensions, foldersOnly = false) {
    workspace();
    const selected = await host.storage.pickWorkspaceFile({extensions, foldersOnly, signal});
    workspace();
    return selected == null ? null : pathOf(selected, foldersOnly);
  }

  async function readProject(path, expected) {
    await pending;
    const {data, sha256} = await read(path, expected);
    if (data.byteLength > 64 * 1024 * 1024) throw Error('The project is too large.');
    if (new TextDecoder().decode(data.subarray(0, 16)) === 'SQLite format 3\u0000') {
      throw Error('This project is a desktop database. Open a text .pcsp project in the browser.');
    }
    const text = decoder.decode(data);
    const project = JSON.parse(text);
    if (!project || typeof project !== 'object') throw Error('This file is not a Picasso Suite project.');
    const links = project.webosMedia ?? [];
    if (!Array.isArray(links)) throw Error('This project has invalid media links.');
    for (const link of links) {
      if (!link || typeof link.path !== 'string' || typeof link.sha256 !== 'string' || !revision.test(link.sha256)) {
        throw Error('This project has invalid media links.');
      }
      await loadMedia(link.path, link.sha256);
    }
    opened.set(path, sha256);
    return {name: baseName(path), path: mediaKey(path), bytes: data};
  }

  async function writeProject(known, name, bytes, paths) {
    let path, expected;
    if (known) {
      path = pathOf(known);
      expected = opened.get(path);
      if (!revision.test(expected)) throw Error('Reopen the project before saving to this file.');
    } else {
      const folder = await pick([], true);
      if (folder == null) return null;
      const chosen = await host.ui.prompt('File name', {title: 'Save Picasso Suite project', value: name, confirmLabel: 'Save', signal});
      if (chosen == null) return null;
      let filename = leaf(chosen.trim());
      if (filename.toLowerCase() === '.pcsp') throw Error('Enter a name before the extension.');
      if (!hasExtension(filename, ['.pcsp'])) filename += '.pcsp';
      path = folder ? folder + '/' + filename : filename;
      expected = null;
    }
    const project = JSON.parse(decoder.decode(bytes));
    project.webosMedia = [...new Set(paths)].map(key => {
      const entry = media.get(key);
      if (!entry) throw Error('Import linked images and videos from Files before saving this project.');
      return {path: entry.path, sha256: entry.sha256};
    });
    try {
      const result = await workspace().write(path, encoder.encode(JSON.stringify(project)), expected, {signal});
      workspace();
      if (!revision.test(result.sha256)) throw Error('Files did not confirm the save.');
      opened.set(path, result.sha256);
      return {name: baseName(path), path: mediaKey(path)};
    } catch (error) {
      if (error?.status === 409) throw Error('This project already exists or changed. Save As under another name to keep both copies.');
      throw error;
    }
  }

  frame.picassoWorkspace = {
    onPage(handler) { pageAction = handler; },
    page(name) {
      for (const button of pages.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.page === name));
      }
    },
    async pickMedia() {
      const path = await pick([...images, ...videos]);
      if (path == null) return null;
      const entry = await loadMedia(path);
      return {name: baseName(path), path: mediaKey(path), bytes: entry.bytes, duration: entry.duration};
    },
    async pickProject() {
      const path = await pick(['.pcsp', '.picasso']);
      return path == null ? null : readProject(path);
    },
    onOpen(handler) {
      const location = host.w.launchContext;
      if (location?.storage === 'account' && location.owner === owner) {
        readProject(pathOf(location.path), location.restore ? undefined : location.sha256)
          .then(handler, error => status.textContent = error.message);
      }
    },
    image(path) { workspace(); return media.get(path)?.bytes ?? null; },
    duration(path) { workspace(); return media.get(path)?.duration ?? null; },
    videoFrame(path, seconds, reduction, lane) {
      workspace();
      const entry = media.get(path);
      if (!entry?.blob) throw Error('Video is offline.');
      let state = entry.lanes.get(lane);
      if (!state) {
        state = prepareVideo(entry.blob, signal);
        entry.lanes.set(lane, state);
      }
      const frame = state.pending.then(async () => {
        await state.ready;
        const {video} = state;
        const target = Math.max(0, Math.min(entry.duration - 0.001, seconds));
        if (Math.abs(video.currentTime - target) > 0.001) {
          const seek = awaitMedia(video, 'seeked', signal);
          video.currentTime = target;
          await seek;
        }
        workspace();
        const scale = Math.min(1 / Math.max(1, reduction), 1280 / video.videoWidth, 720 / video.videoHeight);
        const canvas = state.canvas ??= document.createElement('canvas');
        const width = Math.max(1, Math.round(video.videoWidth * scale));
        const height = Math.max(1, Math.round(video.videoHeight * scale));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        const painter = canvas.getContext('2d', {willReadFrequently: true});
        painter.drawImage(video, 0, 0, width, height);
        return {width, height, rgba: painter.getImageData(0, 0, width, height).data};
      });
      state.pending = frame.catch(() => {});
      return frame;
    },
    saveProject(known, name, bytes, paths) {
      const save = pending.then(() => writeProject(known, name, bytes, paths));
      writing = true;
      pending = save.catch(() => {}).finally(() => { writing = false; });
      return save;
    },
    bind(raw) {
      workspace();
      const path = raw == null ? null : pathOf(raw);
      const sha256 = path ? opened.get(path) : null;
      if (path && !revision.test(sha256)) throw Error('Files returned an invalid revision.');
      host.desktop.updateAccountFileBinding(host.w, {owner, path, sha256});
    },
    state(value) { dirty = value; },
    status(message) { if (!signal.aborted) status.textContent = message; },
    ready() { if (!signal.aborted) status.textContent = 'Picasso Suite is ready'; },
  };

  const ready = (async () => {
    context = await host.storage.workspaceFileContext();
    if (context.owner !== owner) throw Error('Picasso Suite belongs to another Files workspace.');
    workspace();
    releaseWriter = context.registerFileWriter?.(async () => {
      await pending;
      if (dirty || writing) throw Error('Save the Picasso Suite project before transferring Files.');
      transferring = true;
      frame.inert = true;
      return () => { frame.inert = false; transferring = false; };
    });
    frame.src = new URL('./native/index.html', import.meta.url).href;
  })();
  ready.catch(error => { if (!signal.aborted) status.textContent = error.message; });

  return {
    element,
    ready,
    focus: () => frame.focus(),
    async requestClose() {
      await pending;
      return !dirty || host.ui.confirm('Discard unsaved changes to this Picasso Suite project?', {confirmLabel: 'Discard', signal});
    },
    dispose() {
      abort.abort();
      releaseWriter?.();
      for (const entry of media.values()) for (const lane of entry.lanes.values()) lane.dispose();
      media.clear();
    },
  };
}
