import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  Excalidraw,
  exportToBlob,
  convertToExcalidrawElements,
  CaptureUpdateAction,
  getSceneVersion,
  MainMenu,
} from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import { api, blobToDataUrl, randomId } from './api.js';

const SAVE_DELAY_MS = 1500;
const RETRY_MS = 2000;
const NOT_LOADED = 'the drawing has not loaded yet';
const MAX_IMAGE_SCENE_WIDTH = 1400;

function imageSize(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = reject;
    img.src = dataUrl;
  });
}

/**
 * Excalidraw canvas for one session. Loads and autosaves the scene; exposes
 * exportPng(), placeImage(), isEmpty() through ref.
 */
export default function Canvas({ sessionId, ref, onEmptyChange, theme = 'dark' }) {
  const apiRef = useRef(null);
  const uploaded = useRef(new Set()); // file ids the server already has
  const lastVersion = useRef(null);
  const saveTimer = useRef(null);
  const saveRef = useRef(null);
  const mounted = useRef(true);
  const emptyRef = useRef(true);

  const [initialData, setInitialData] = useState(null);
  const [loadError, setLoadError] = useState(null);

  // The canvas opens only once the saved drawing is here. An empty one shown after a failed load
  // would autosave over the drawing on the PC.
  useEffect(() => {
    let stopped = false;
    let timer;
    const load = () => api(`/api/sessions/${sessionId}/scene`).then((scene) => {
      if (stopped) return;
      uploaded.current = new Set(Object.keys(scene.files ?? {}));
      lastVersion.current = getSceneVersion(scene.elements ?? []);
      setInitialData({
        elements: scene.elements ?? [],
        files: scene.files ?? {},
        appState: { viewBackgroundColor: '#ffffff', currentItemStrokeWidth: 2, ...scene.appState },
        scrollToContent: true,
      });
    }).catch((error) => {
      if (stopped) return;
      setLoadError(error.message);
      if (error.status !== 404) timer = setTimeout(load, RETRY_MS);
    });
    load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [sessionId]);

  const onApi = useCallback((a) => {
    apiRef.current = a;
    // Sketching is the main job: start with the pen.
    setTimeout(() => a.setActiveTool({ type: 'freedraw' }), 0);
  }, []);

  const saveIn = useCallback((delay) => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      saveRef.current();
    }, delay);
  }, []);

  const save = useCallback(async () => {
    const ex = apiRef.current;
    if (!ex) return;
    const elements = ex.getSceneElementsIncludingDeleted();
    const allFiles = ex.getFiles();
    const files = {};
    for (const [id, f] of Object.entries(allFiles)) if (!uploaded.current.has(id)) files[id] = f;
    const { viewBackgroundColor } = ex.getAppState();
    try {
      await api(`/api/sessions/${sessionId}/scene`, {
        method: 'PUT',
        body: { elements: elements.filter((e) => !e.isDeleted), appState: { viewBackgroundColor }, files },
      });
      for (const id of Object.keys(files)) uploaded.current.add(id);
    } catch (err) {
      console.warn('scene save failed', err);
      // The server may be restarting, and there may be no further stroke to trigger another save.
      if (mounted.current && err.status !== 404 && !saveTimer.current) saveIn(RETRY_MS);
    }
  }, [sessionId, saveIn]);
  saveRef.current = save;

  // Flush a pending save when switching sessions, or when the tablet sleeps or leaves the app.
  useEffect(() => {
    mounted.current = true;
    const flush = () => {
      if (!saveTimer.current) return;
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
      save();
    };
    const onHidden = () => { if (document.hidden) flush(); };
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      mounted.current = false;
      flush();
    };
  }, [save]);

  const onChange = useCallback(
    (elements) => {
      const empty = !elements.some((e) => !e.isDeleted);
      if (empty !== emptyRef.current) {
        emptyRef.current = empty;
        onEmptyChange?.(empty);
      }
      const version = getSceneVersion(elements);
      if (version === lastVersion.current) return; // pan/zoom/selection only
      lastVersion.current = version;
      saveIn(SAVE_DELAY_MS);
    },
    [saveIn, onEmptyChange],
  );

  useImperativeHandle(
    ref,
    () => ({
      isEmpty: () => !apiRef.current?.getSceneElements().length,

      /** PNG data URL of the whole drawing on white, or null if the canvas is empty. */
      async exportPng() {
        const ex = apiRef.current;
        if (!ex) throw new Error(NOT_LOADED);
        const elements = ex.getSceneElements();
        if (!elements.length) return null;
        const blob = await exportToBlob({
          elements,
          appState: { ...ex.getAppState(), exportBackground: true, exportWithDarkMode: false, viewBackgroundColor: '#ffffff' },
          files: ex.getFiles(),
          mimeType: 'image/png',
          exportPadding: 24,
          maxWidthOrHeight: 2400,
        });
        return blobToDataUrl(blob);
      },

      /** Put an image on the canvas (locked, behind everything). replace clears the canvas first; undo restores it. */
      async placeImage(urlOrBlob, { replace = false } = {}) {
        const ex = apiRef.current;
        if (!ex) throw new Error(NOT_LOADED);
        const blob = typeof urlOrBlob === 'string' ? await fetch(urlOrBlob, { credentials: 'same-origin' }).then((r) => r.blob()) : urlOrBlob;
        const dataURL = await blobToDataUrl(blob);
        const { width, height } = await imageSize(dataURL);
        const scale = Math.min(1, MAX_IMAGE_SCENE_WIDTH / width);
        const fileId = randomId();
        ex.addFiles([{ id: fileId, dataURL, mimeType: blob.type || 'image/png', created: Date.now() }]);
        const [el] = convertToExcalidrawElements([
          { type: 'image', fileId, x: 0, y: 0, width: width * scale, height: height * scale },
        ]);
        const image = { ...el, locked: true, status: 'saved' };
        const elements = replace ? [image] : [image, ...ex.getSceneElementsIncludingDeleted()];
        ex.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
        ex.setActiveTool({ type: 'freedraw' });
        ex.updateScene({ appState: { currentItemStrokeColor: '#e03131' } });
        requestAnimationFrame(() => ex.scrollToContent(image, { fitToContent: true }));
      },
    }),
    [],
  );

  if (!initialData) {
    return (
      <div className="canvas"><div className="loading" role="status">{loadError
        ? <div className="connect-error"><p>Can't load this drawing from the PC. Trying again…</p><p className="muted">{loadError}</p></div>
        : 'Loading…'}</div></div>
    );
  }
  return (
    <div className="canvas">
      <Excalidraw
        key={sessionId}
        excalidrawAPI={onApi}
        theme={theme}
        initialData={initialData}
        onChange={onChange}
        handleKeyboardGlobally={false}
        UIOptions={{
          canvasActions: {
            loadScene: false,
            saveToActiveFile: false,
            export: false,
            saveAsImage: true,
            toggleTheme: false,
            changeViewBackgroundColor: true,
            clearCanvas: true,
          },
        }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}
