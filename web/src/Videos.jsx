import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { api, randomId, uploadFile } from './api.js';
import { fitRect, formatTime, notesAt, sortNotes } from '../../shared/video-files.js';
import './model/styles.css'; // shared review layout; loads with Models otherwise
import './videos.css';

const FRAME = 1 / 30; // Step size. Browsers don't report a video's frame rate.
const SPEEDS = [0.25, 0.5, 1, 1.5, 2];
const SAVE_DELAY_MS = 800;

/** Draw the paused frame into an image. JPEG for stored stills, PNG for the sketch canvas. */
function captureFrame(video, type = 'image/jpeg', maxWidth = 1280) {
  const scale = Math.min(1, maxWidth / video.videoWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL(type, 0.85);
}

export default function Videos({ session, onSelect, onSketch, active, ref }) {
  const [list, setList] = useState([]);
  const [search, setSearch] = useState('');
  const [video, setVideo] = useState(null);
  const [review, setReview] = useState(null);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [ready, setReady] = useState(false);
  const [frame, setFrame] = useState(null);
  const [upload, setUpload] = useState(null);
  const player = useRef(null), stage = useRef(null), fileInput = useRef(null);
  const current = useRef(null), dirty = useRef(false), saving = useRef(null), timer = useRef(null);
  const base = `/api/sessions/${session.id}/videos`;
  const videoId = session.reviewVideoId;

  const update = (next) => {
    current.current = next; dirty.current = true; setReview(next); setStatus('Unsaved notes');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => save().catch(() => {}), SAVE_DELAY_MS);
  };

  async function save() {
    clearTimeout(timer.current);
    if (saving.current) await saving.current.catch(() => {});
    if (!video || !current.current || !dirty.current) return;
    const input = current.current;
    const operation = api(`${base}/${videoId}/review`, { method: 'PUT', body: {
      revision: input.revision, duration: player.current?.duration || undefined,
      notes: input.notes.map(({ hasStill, ...note }) => note),
    } });
    saving.current = operation;
    setStatus('Saving notes…'); setError('');
    try {
      const saved = await operation;
      const unchanged = current.current === input;
      // Keep edits made while saving; they go in the next save at the new revision.
      current.current = unchanged ? saved : { ...current.current, revision: saved.revision, stale: false };
      dirty.current = !unchanged;
      setReview(current.current); setStatus(unchanged ? 'Notes saved' : 'Unsaved notes');
    } catch (err) { setError(err.message); setStatus('Notes were not saved'); throw err; }
    finally { saving.current = null; }
    if (dirty.current) await save();
  }

  /** Store a still of the paused frame for a note, after the note itself is saved (saving prunes stills of unknown notes). */
  async function saveStill(noteId) {
    const element = player.current;
    if (!element?.videoWidth) return;
    const image = captureFrame(element);
    await save();
    await api(`${base}/${videoId}/stills/${noteId}`, { method: 'PUT', body: { image } });
    if (current.current) {
      current.current = { ...current.current, notes: current.current.notes.map((n) => n.id === noteId ? { ...n, hasStill: true } : n) };
      setReview(current.current);
    }
  }

  useEffect(() => {
    const warn = (e) => { if (dirty.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); clearTimeout(timer.current); };
  }, []);

  useEffect(() => {
    let live = true;
    api(base).then((videos) => { if (live) setList(videos); }, (err) => { if (live) setError(err.message); });
    return () => { live = false; };
  }, [base, session.projectId, session.turns.length, reload]);

  useEffect(() => {
    setVideo(null); setReview(null); current.current = null; dirty.current = false;
    setSelected(null); setStatus(''); setError(''); setPlaying(false); setTime(0); setDuration(0); setReady(false);
    if (!videoId) return;
    let live = true;
    api(`${base}/${videoId}`).then((data) => {
      if (!live) return;
      setVideo(data); setReview(data.review); current.current = data.review;
      setStatus(data.review.stale ? 'The video file changed since these notes were saved' : data.review.notes.length ? 'Notes saved' : '');
    }, (err) => { if (live) setError(err.message); });
    return () => { live = false; };
  }, [base, videoId, reload]);

  // Keep the tap layer on the picture itself, not the letterbox around it.
  useLayoutEffect(() => {
    const element = player.current, box = stage.current;
    if (!element || !box) return;
    const measure = () => setFrame(fitRect(box.clientWidth, box.clientHeight, element.videoWidth, element.videoHeight));
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    element.addEventListener('loadedmetadata', measure);
    measure();
    return () => { observer.disconnect(); element.removeEventListener('loadedmetadata', measure); };
  }, [video]);

  // timeupdate fires only a few times a second; follow playback per frame so markers keep up.
  useEffect(() => {
    if (!playing) return;
    let id;
    const tick = () => { setTime(player.current?.currentTime ?? 0); id = requestAnimationFrame(tick); };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing]);
  useEffect(() => { if (!active) player.current?.pause(); }, [active]);
  useEffect(() => {
    const pause = () => { if (document.hidden) player.current?.pause(); };
    document.addEventListener('visibilitychange', pause);
    return () => document.removeEventListener('visibilitychange', pause);
  }, []);

  const seek = (t) => {
    const element = player.current;
    if (!element) return;
    const end = element.duration || duration || 0;
    element.currentTime = Math.max(0, Math.min(end, t));
    setTime(element.currentTime);
  };
  const pause = () => player.current?.pause();
  const togglePlay = () => {
    const element = player.current;
    if (!element) return;
    if (element.paused) { setSelected(null); element.play().catch((err) => setError(err.message)); } else element.pause();
  };
  const step = (frames) => { pause(); seek((player.current?.currentTime ?? 0) + frames * FRAME); };
  const selectNote = (id) => {
    pause();
    setSelected(id);
    const note = current.current?.notes.find((n) => n.id === id);
    if (note) seek(note.start);
  };
  const editNote = (id, change) => update({ ...current.current, notes: current.current.notes.map((n) => n.id === id ? { ...n, ...change } : n) });

  const addNote = (point) => {
    if (!current.current || !ready) return;
    pause();
    const start = player.current.currentTime;
    const id = randomId();
    update({ ...current.current, notes: [...current.current.notes, { id, start, comment: '', resolved: false, ...point }] });
    setSelected(id);
    saveStill(id).catch((err) => setError(`The still was not saved: ${err.message}`));
  };

  const ordered = sortNotes(review?.notes ?? []);
  const note = ordered.find((n) => n.id === selected);
  const number = (id) => ordered.findIndex((n) => n.id === id) + 1;
  const onNoteFrame = note && Math.abs(time - note.start) < FRAME / 2;
  const showing = notesAt(note ? [note] : ordered, time);

  const tapFrame = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const point = { x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) };
    // A selected note on its own frame takes the tap as its spot; otherwise a tap plays or pauses.
    if (note && onNoteFrame && !playing) editNote(note.id, point);
    else togglePlay();
  };

  const setStart = () => {
    const t = player.current.currentTime;
    if (note.end !== undefined && t >= note.end) { setError('The start must be before the end. Move the end first.'); return; }
    const { x, y, ...rest } = note;
    // A spot belongs to the old frame, so it goes when the start moves.
    update({ ...current.current, notes: current.current.notes.map((n) => n.id === note.id ? { ...rest, start: t, hasStill: false } : n) });
    saveStill(note.id).catch((err) => setError(`The still was not saved: ${err.message}`));
  };
  const setEnd = () => {
    const t = player.current.currentTime;
    if (t <= note.start) { setError('Move past the note\'s start, then set the end there.'); return; }
    editNote(note.id, { end: t });
  };
  const clearEnd = () => { const { end, ...rest } = note; update({ ...current.current, notes: current.current.notes.map((n) => n.id === note.id ? rest : n) }); };
  const clearPoint = () => { const { x, y, ...rest } = note; update({ ...current.current, notes: current.current.notes.map((n) => n.id === note.id ? rest : n) }); };

  const attachment = () => ({ kind: 'video', id: videoId, title: video.title, reviewRevision: current.current.revision, currentTime: player.current.currentTime });

  useImperativeHandle(ref, () => ({
    save,
    async prepare() {
      if (!video || !ready || error) throw new Error(error || 'Load a video before sending it.');
      pause();
      await save();
      return { preview: captureFrame(player.current, 'image/png', 1600), video: attachment() };
    },
  }));

  const choose = async (id) => {
    try { await save(); await onSelect(id); } catch (err) { setError(err.message); }
  };
  const refresh = () => {
    if (dirty.current && !window.confirm('Reload and discard unsaved notes?')) return;
    dirty.current = false;
    setReload((n) => n + 1);
  };
  const pickUpload = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUpload(0); setError('');
    try {
      await save();
      const created = await uploadFile(`${base}?name=${encodeURIComponent(file.name)}`, file, setUpload);
      setReload((n) => n + 1);
      await onSelect(created.id);
    } catch (err) { setError(err.message); }
    finally { setUpload(null); }
  };

  const total = duration || video?.review.duration || 0;
  const at = (t) => `${total ? Math.min(100, (t / total) * 100) : 0}%`;
  const filtered = list.filter((v) => `${v.title} ${v.description}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <section className="models-workspace videos-workspace" aria-label="Videos">
      <div className="model-picker">
        <label>Video
          <select aria-label="Video" value={videoId ?? ''} onChange={(e) => choose(e.target.value || null)}>
            <option value="">Choose a video</option>
            {list.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
          </select>
        </label>
        <button className="btn small" disabled={upload !== null} onClick={() => fileInput.current.click()}>
          {upload !== null ? `Uploading ${Math.round(upload * 100)}%` : 'Upload video'}
        </button>
        <button className="btn small" onClick={refresh}>Refresh</button>
        <input ref={fileInput} type="file" accept="video/*" hidden onChange={pickUpload} aria-label="Upload a video file" />
      </div>
      {!videoId && <div className="models-welcome">
        <h2>Review a video</h2>
        <p>Pause on a moment, add a note, and tap the frame to mark the spot. Give a note an end time to cover a range. Send the notes and stills to your agent.</p>
        <label className="model-search">Find a project video<input type="search" aria-label="Find a video" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="File or folder name" /></label>
        <ul className="model-file-list">{filtered.slice(0, 100).map((v) =>
          <li key={v.id}><button onClick={() => choose(v.id)}><strong>{v.title}</strong><span>{v.description}</span></button></li>)}</ul>
        {!list.length && <p className="muted">No videos in this project yet. Upload one, or ask an agent to save a clip in its outbox.</p>}
      </div>}
      {videoId && <div className="model-review">
        <div className="model-tools video-tools">
          <button className="btn small" disabled={!ready} onClick={togglePlay}>{playing ? 'Pause' : 'Play'}</button>
          <button className="btn small" disabled={!ready} onClick={() => step(-1)} aria-label="Back one frame">-1 frame</button>
          <button className="btn small" disabled={!ready} onClick={() => step(1)} aria-label="Forward one frame">+1 frame</button>
          <select aria-label="Playback speed" value={speed} onChange={(e) => { const s = Number(e.target.value); setSpeed(s); if (player.current) player.current.playbackRate = s; }}>
            {SPEEDS.map((s) => <option key={s} value={s}>{s}x</option>)}
          </select>
          <button className="btn small" disabled={!ready || !review} onClick={() => addNote()}>Add note</button>
          <button className="btn small" disabled={!ready} onClick={async () => {
            try { pause(); await save(); await onSketch(captureFrame(player.current, 'image/png', 1600), attachment()); } catch (err) { setError(err.message); }
          }}>Sketch on frame</button>
        </div>
        <div className="video-timeline">
          <output data-testid="video-time">{formatTime(time)}</output>
          <div className="video-track">
            <div className="video-marks" aria-label="Notes on the timeline">
              {ordered.map((n) => <button key={n.id} className={`video-mark ${n.end !== undefined ? 'range' : ''}`} aria-pressed={n.id === selected}
                style={{ left: at(n.start), ...(n.end !== undefined ? { width: `calc(${at(n.end)} - ${at(n.start)})` } : {}) }}
                aria-label={`Note ${number(n.id)} at ${formatTime(n.start)}`} onClick={() => selectNote(n.id)} />)}
            </div>
            <input aria-label="Video time" type="range" min="0" max={total || 0} step="0.01" value={Math.min(time, total || 0)} disabled={!ready}
              onChange={(e) => { pause(); seek(Number(e.target.value)); }} />
          </div>
          <output className="muted">{formatTime(total)}</output>
        </div>
        <div className="model-stage video-stage" ref={stage}>
          <video ref={player} src={`${base}/${videoId}/file`} playsInline preload="auto"
            onLoadedMetadata={(e) => { setDuration(e.currentTarget.duration); setReady(true); e.currentTarget.playbackRate = speed; }}
            onTimeUpdate={(e) => { if (!playing) setTime(e.currentTarget.currentTime); }}
            onSeeked={(e) => setTime(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)} onPause={(e) => { setPlaying(false); setTime(e.currentTarget.currentTime); }}
            onError={() => setError('This browser cannot play this file. Re-encode it as MP4 (H.264) or WebM.')} />
          {frame && <div className="video-frame" data-testid="video-frame" onClick={tapFrame}
            style={{ left: frame.left, top: frame.top, width: frame.width, height: frame.height }}>
            {showing.filter((n) => n.x !== undefined).map((n) => <span key={n.id} className={`video-spot ${n.id === selected ? 'selected' : ''}`}
              style={{ left: `${n.x * 100}%`, top: `${n.y * 100}%` }}>{number(n.id)}</span>)}
          </div>}
          {!selected && showing.some((n) => n.comment) && <div className="video-subtitles" aria-live="polite">
            {showing.filter((n) => n.comment).map((n) => <p key={n.id}><strong>{number(n.id)}</strong> {n.comment}</p>)}
          </div>}
          <div className="model-caption">{video ? video.title : 'Loading video…'}</div>
          {ready && <div className="model-gesture">{note && onNoteFrame && !playing ? `Tap the frame to mark the spot for note ${number(note.id)}.` : 'Tap the frame to play or pause.'}</div>}
        </div>
        <div className="model-notes">
          <div className="model-note-head"><strong>Notes ({ordered.length})</strong><span role="status">{status}</span>
            <button className="btn small" disabled={!video} onClick={() => save().catch(() => {})}>Save notes</button>
          </div>
          {review?.stale && <div className="model-stale">The video file changed since these notes were saved. Check the times before relying on them.</div>}
          <div className="model-pin-tabs">{ordered.map((n) => <button key={n.id} className="btn small" aria-pressed={n.id === selected} onClick={() => selectNote(n.id)}>
            {number(n.id)} · {formatTime(n.start)}{n.resolved ? ' Done' : ''}
          </button>)}</div>
          {note ? <div className="model-pin-editor">
            <p data-testid="note-time">{note.end !== undefined ? `${formatTime(note.start)} to ${formatTime(note.end)}` : `At ${formatTime(note.start)}`}
              <span className="muted">{note.x !== undefined ? ' · spot marked' : ''}</span></p>
            <textarea aria-label="Note comment" placeholder="What should change here?" value={note.comment} onChange={(e) => editNote(note.id, { comment: e.target.value })} maxLength={4000} />
            <div className="model-pin-actions">
              <button className="btn small" onClick={setStart}>Start here</button>
              <button className="btn small" onClick={setEnd}>End here</button>
              {note.end !== undefined && <button className="btn small" onClick={clearEnd}>Single frame</button>}
              {note.x !== undefined && <button className="btn small" onClick={clearPoint}>Clear spot</button>}
              <button className="btn small" onClick={() => editNote(note.id, { resolved: !note.resolved })}>{note.resolved ? 'Reopen' : 'Resolve'}</button>
              <button className="btn small" onClick={() => { update({ ...current.current, notes: current.current.notes.filter((n) => n.id !== note.id) }); setSelected(null); }}>Delete</button>
            </div>
          </div> : <p className="muted">Pause where something needs changing and choose Add note. To cover a range, play on and choose End here.</p>}
        </div>
      </div>}
      {error && <div className="model-error" role="alert">{error} <button className="btn small" onClick={() => setError('')}>Dismiss</button> <button className="btn small" onClick={refresh}>Reload</button></div>}
    </section>
  );
}
