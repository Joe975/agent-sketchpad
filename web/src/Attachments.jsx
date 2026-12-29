import { useRef } from 'react';
import { blobToDataUrl, uploadFile } from './api.js';
import { addFiles, packFiles, pastedFiles, pasteHasText, MAX_FILES } from './attach-files.js';
import PhotoButton from './PhotoButton.jsx';

export { MAX_FILES };

/** Turn picked File objects into the JSON the server accepts, uploading large ones first. Undefined when there are none. */
export async function readAttachments(files = [], onProgress) {
  if (!files.length) return undefined;
  return packFiles(files, { read: blobToDataUrl, upload: (file, progress) => uploadFile('/api/uploads', file, progress), onProgress });
}

function attach(files, picked, onChange) {
  const added = addFiles(files, picked);
  onChange(added.files);
  if (added.problem) window.alert(added.problem);
}

/** onPaste handler for a text box: pasted images or files join the attachment list. */
export function pasteFilesHandler(files, onChange, disabled) {
  return (event) => {
    if (disabled) return;
    const pasted = pastedFiles(event.clipboardData);
    if (!pasted.length) return;
    if (!pasteHasText(event.clipboardData)) event.preventDefault();
    attach(files, pasted, onChange);
  };
}

/** Buttons that open the file chooser, or the camera and gallery, and add to the list. */
export function AttachButton({ files = [], onChange, disabled, small = true, label = 'Attach files' }) {
  const input = useRef(null);
  const add = (event) => {
    const picked = [...(event.target.files ?? [])];
    event.target.value = '';
    attach(files, picked, onChange);
  };
  return (
    <>
      <input ref={input} type="file" multiple hidden onChange={add} aria-label="Choose files to attach" />
      <button type="button" className={`btn attach-btn${small ? ' small' : ''}`} disabled={disabled || files.length >= MAX_FILES}
        aria-label="Attach files" onClick={() => input.current.click()}>{label}</button>
      <PhotoButton multiple video label="Add a photo or video" className={`btn attach-btn${small ? ' small' : ''}`} disabled={disabled || files.length >= MAX_FILES}
        onPick={(picked) => attach(files, picked, onChange)} />
    </>
  );
}

/** A removable chip per picked file, and how far large ones have uploaded (`progress`, 0 to 1) while sending. */
export function AttachChips({ files = [], onChange, disabled, progress = null }) {
  if (!files.length) return null;
  return (
    <div className="attach-picker">
      {progress !== null && <span className="attach-progress" role="status">Uploading {Math.round(progress * 100)}%</span>}
      {files.map((file, index) => (
        <span key={`${file.name}-${index}`} className="attach-chip">
          {file.name}
          <button type="button" aria-label={`Remove ${file.name}`} disabled={disabled}
            onClick={() => onChange(files.filter((_, i) => i !== index))}>x</button>
        </span>
      ))}
    </div>
  );
}

export default function AttachPicker(props) {
  return (
    <div className="attach-picker">
      <AttachButton {...props} />
      <AttachChips {...props} />
    </div>
  );
}
