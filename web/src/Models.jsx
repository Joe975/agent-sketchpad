import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { api, randomId } from './api.js';
import { createModelScene } from './model/scene.js';
import './model/styles.css';

export default function Models({ session, examples, onSelect, onExample, onSketch, active, ref, theme = 'dark' }) {
  const [list, setList] = useState([]);
  const [search, setSearch] = useState('');
  const [model, setModel] = useState(null);
  const [review, setReview] = useState(null);
  const [selected, setSelected] = useState(null);
  const [mode, setMode] = useState('orbit');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [clips, setClips] = useState([]);
  const [clip, setClip] = useState('');
  const [clipTime, setClipTime] = useState(0);
  const themeRef = useRef(theme);
  const clipRef = useRef('');
  clipRef.current = clip;
  const host = useRef(null), scene = useRef(null), current = useRef(null), dirty = useRef(false), saving = useRef(null);
  const base = `/api/sessions/${session.id}/models`;
  const modelId = session.reviewModelId;

  const update = (next) => {
    current.current = next; dirty.current = true; setReview(next); setStatus('Unsaved notes');
  };
  const chooseClip = (name) => {
    scene.current?.setClip(name);
    setClip(name); setClipTime(0);
  };
  const seek = (time) => setClipTime(scene.current?.setTime(time) ?? 0);
  const selectPin = (id) => {
    setSelected(id);
    const pin = current.current?.pins.find((p) => p.id === id);
    if (!pin) return;
    // Return an animated model to the pose the pin was placed on.
    if (pin.animation && scene.current?.clips().some((c) => c.name === pin.animation.clip)) {
      if (pin.animation.clip !== clipRef.current) chooseClip(pin.animation.clip);
      seek(pin.animation.time);
    }
    scene.current?.restore(pin.camera);
  };
  useEffect(() => {
    const warn = (e) => { if (dirty.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  useEffect(() => {
    let active = true;
    api(base).then((models) => { if (active) setList(models); }, (err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [base, session.projectId, session.turns.length, reload]);

  useEffect(() => {
    if (!modelId) { setModel(null); setReview(null); current.current = null; return; }
    const controller = new AbortController();
    let view;
    setLoading(true); setError(''); setSelected(null); setStatus(''); setMode('orbit');
    setPlaying(false); setClips([]); setClip(''); setClipTime(0);
    setModel(null); setReview(null); current.current = null; dirty.current = false;
    (async () => {
      const data = await api(`${base}/${modelId}`);
      if (controller.signal.aborted) return;
      view = createModelScene(host.current, {
        onTap: (pin) => {
          const id = randomId();
          const next = { ...current.current, pins: [...current.current.pins, { ...pin, id, comment: '', resolved: false }] };
          update(next); setSelected(id);
        },
        onPin: selectPin,
        onError: setError,
      });
      view.setTheme(themeRef.current);
      scene.current = view;
      await view.load(data, `${base}/${modelId}`, controller.signal);
      if (controller.signal.aborted) return;
      const loaded = view.clips();
      setClips(loaded); setClip(loaded[0]?.name ?? '');
      setModel(data); setReview(data.review); current.current = data.review;
      setStatus(data.review.stale ? 'Model changed since these notes were saved' : 'Notes saved');
    })().catch((err) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); view?.dispose(); scene.current = null; };
  }, [base, modelId, reload]);

  useEffect(() => { scene.current?.drawPins(review?.pins ?? [], selected); }, [review, selected]);
  useEffect(() => { scene.current?.setMode(mode); }, [mode, model]);
  useEffect(() => { themeRef.current = theme; scene.current?.setTheme(theme); }, [theme]);
  useEffect(() => {
    const pause = () => { if (document.hidden) setPlaying(false); };
    document.addEventListener('visibilitychange', pause);
    return () => document.removeEventListener('visibilitychange', pause);
  }, []);
  useEffect(() => { if (!active) setPlaying(false); }, [active]);
  useEffect(() => {
    if (!playing || !active || !clips.length) return;
    let frame, previous = performance.now(), shown = 0;
    const advance = (now) => {
      const time = scene.current?.advance((now - previous) / 1000) ?? 0;
      previous = now;
      if (now - shown > 100) { shown = now; setClipTime(time); } // the slider doesn't need every frame
      frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [playing, active, model, clips]);

  async function save(acceptRevision = false) {
    if (saving.current) await saving.current;
    if (!model || !current.current || (!dirty.current && !acceptRevision)) return;
    const input = current.current;
    const operation = api(`${base}/${modelId}/review`, { method: 'PUT', body: {
      ...input, modelHash: model.modelHash, acceptRevision,
    } });
    saving.current = operation;
    setStatus('Saving notes…'); setError('');
    try {
      const saved = await operation;
      const unchanged = current.current === input;
      current.current = unchanged ? saved : { ...saved, pins: current.current.pins };
      dirty.current = !unchanged;
      setReview(current.current); setStatus(unchanged ? 'Notes saved' : 'Unsaved notes');
    } catch (err) { setError(err.message); setStatus('Notes were not saved'); throw err; }
    finally { saving.current = null; }
    if (dirty.current) await save();
  }

  useImperativeHandle(ref, () => ({
    save,
    async prepare() {
      if (!model || loading || error || review?.stale) throw new Error(error || 'Load and review the model before sending it.');
      await save();
      return { preview: scene.current.capture(), model: { id: modelId, title: model.title,
        modelHash: model.modelHash, reviewRevision: current.current.revision } };
    },
  }));

  const choose = async (id) => {
    try { await save(); await onSelect(id); } catch (err) { setError(err.message); }
  };
  const pin = review?.pins.find((p) => p.id === selected);
  const editPin = (change) => update({ ...current.current, pins: current.current.pins.map((p) => p.id === selected ? { ...p, ...change } : p) });
  const refresh = () => {
    if (dirty.current && !window.confirm('Reload the model and discard unsaved notes?')) return;
    setReload((n) => n + 1);
  };

  return (
    <section className="models-workspace" aria-label="Models">
      <div className="model-picker">
        <label>Model
          <select aria-label="3D model" value={modelId ?? ''} onChange={(e) => choose(e.target.value || null)}>
            <option value="">Choose a model</option>
            {list.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
          </select>
        </label>
        <button className="btn small" onClick={refresh}>Refresh models</button>
      </div>
      {!modelId && <div className="models-welcome">
        <h2>Review a model</h2>
        <p>Rotate a part, tap its surface to leave a note, then send the view and pins to your agent.</p>
        {examples.map((item) => <button className="model-example" key={item.id} onClick={() => onExample(item)}>
          <strong>{item.title}</strong><span>{item.description}</span><span>Open example</span>
        </button>)}
        <label className="model-search">Find a project model<input type="search" aria-label="Find a model" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Part or folder name" /></label>
        <ul className="model-file-list">{list.filter((m) => `${m.title} ${m.description}`.toLowerCase().includes(search.toLowerCase())).slice(0, 100).map((m) =>
          <li key={m.id}><button onClick={() => choose(m.id)}><strong>{m.title}</strong><span>{m.description}</span></button></li>)}</ul>
        {!list.length && <p className="muted">Choose a project with GLB files, or STL files in its models folders, or open the example.</p>}
      </div>}
      <div className={`model-review ${modelId ? '' : 'model-hidden'}`}>
        <div className="model-tools">
          <button className="btn small" aria-pressed={mode === 'orbit'} onClick={() => setMode('orbit')}>Rotate</button>
          <button className="btn small" aria-pressed={mode === 'pin'} disabled={!model} onClick={() => setMode('pin')}>Add pin</button>
          <button className="btn small" onClick={() => scene.current?.fit()}>Fit</button>
          <button className="btn small" onClick={() => scene.current?.fit('top')}>Top</button>
          <button className="btn small" onClick={() => scene.current?.fit('side')}>Side</button>
          <button className="btn small" disabled={!model || loading} onClick={async () => {
            try { await save(); await onSketch(scene.current.capture(), { id: modelId, title: model.title,
              modelHash: model.modelHash, reviewRevision: current.current.revision }); } catch (err) { setError(err.message); }
          }}>Sketch on view</button>
        </div>
        {clips.length > 0 && <div className="model-motion" aria-label="Animation">
          <div className="model-motion-actions">
            <button className="btn small" onClick={() => {
              if (!playing) setMode('orbit');
              setPlaying((value) => !value);
            }}>{playing ? 'Pause' : 'Play'}</button>
            {clips.length > 1 && <select aria-label="Animation clip" value={clip} onChange={(e) => { setPlaying(false); chooseClip(e.target.value); }}>
              {clips.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>}
            {clips.length === 1 && <span>{clip}</span>}
          </div>
          <label>Time <output data-testid="clip-time">{clipTime.toFixed(2)} s</output>
            <input aria-label="Animation time" type="range" min="0" max={clips.find((c) => c.name === clip)?.duration ?? 0} step="0.01" value={clipTime}
              onChange={(event) => { setPlaying(false); seek(Number(event.target.value)); }} />
          </label>
        </div>}
        <div className="model-stage">
          <div className="model-viewport" ref={host} />
          <div className="model-caption">{loading ? 'Loading model…' : model ? `${model.title} · ${model.units} · ${model.up} up` : ''}</div>
          {model && <div className="model-gesture">{mode === 'pin' ? 'Tap a surface to add a pin. Drag to rotate.' : 'Drag to rotate. Pinch to zoom and pan.'}</div>}
        </div>
        <div className="model-notes">
          <div className="model-note-head"><strong>Pins ({review?.pins.length ?? 0})</strong><span role="status">{status}</span>
            <button className="btn small" disabled={!model || review?.stale} onClick={() => save().catch(() => {})}>Save notes</button>
          </div>
          {review?.stale && <div className="model-stale">The geometry changed. Check the old pin locations before using them.
            <button className="btn small" onClick={() => save(true).catch(() => {})}>Accept this revision</button>
          </div>}
          <div className="model-pin-tabs">{review?.pins.map((p, i) => <button key={p.id} className="btn small" aria-pressed={p.id === selected} onClick={() => selectPin(p.id)}>
            {i + 1}{p.resolved ? ' Done' : ''}
          </button>)}</div>
          {pin ? <div className="model-pin-editor">
            <p>{model?.parts.find((p) => p.id === pin.partId)?.name} <span className="muted">({pin.position.map((n) => n.toFixed(model?.units === 'm' ? 3 : 1)).join(', ')} {model?.units ?? 'mm'} in {model?.format === 'glb' ? 'the GLB frame' : 'CAD frame'})
              {pin.animation && ` · saved at ${pin.animation.clip} ${pin.animation.time.toFixed(2)} s`}</span></p>
            <textarea aria-label="Pin comment" placeholder="What should change here?" value={pin.comment} onChange={(e) => editPin({ comment: e.target.value })} maxLength={4000} />
            <div className="model-pin-actions">
              <button className="btn small" onClick={() => editPin({ resolved: !pin.resolved })}>{pin.resolved ? 'Reopen pin' : 'Resolve pin'}</button>
              <button className="btn small" onClick={() => { update({ ...current.current, pins: current.current.pins.filter((p) => p.id !== selected) }); setSelected(null); }}>Delete pin</button>
            </div>
          </div> : <p className="muted">Choose Add pin, then tap the part you want to discuss. Tap a pin number to return to its saved view.</p>}
        </div>
      </div>
      {error && <div className="model-error" role="alert">{error} <button className="btn small" onClick={refresh}>Reload model and notes</button></div>}
    </section>
  );
}
