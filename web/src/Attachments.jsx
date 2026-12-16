import { useRef } from 'react';
import { blobToDataUrl } from './api.js';
import { addFiles, pastedFiles, pasteHasText, MAX_FILES } from './attach-files.js';

export { MAX_FILES };

/** Turn picked File objects into the JSON the server accepts. */
export async function readAttachments(files = []) {
  return Promise.all(files.map(async (file) => ({ name: file.name, data: await blobToDataUrl(file) })));
}

/** onPaste handler for a text box: pasted images or files join the attachment list. */
export function pasteFilesHandler(files, onChange, disabled) {
  return (event) => {
    if (disabled) return;
    const pasted = pastedFiles(event.clipboardData);
    if (!pasted.length) return;
    if (!pasteHasText(event.clipboardData)) event.preventDefault();
    onChange(addFiles(files, pasted));
  };
}

/** Button that opens the file chooser and adds to the list. */
export function AttachButton({ files = [], onChange, disabled, small = true, label = 'Attach files' }) {
  const input = useRef(null);
  const add = (event) => {
    const picked = [...(event.target.files ?? [])];
    event.target.value = '';
    onChange(addFiles(files, picked));
  };
  return (
    <>
      <input ref={input} type="file" multiple hidden onChange={add} aria-label="Choose files to attach" />
      <button type="button" className={`btn attach-btn${small ? ' small' : ''}`} disabled={disabled || files.length >= MAX_FILES}
        aria-label="Attach files" onClick={() => input.current.click()}>{label}</button>
    </>
  );
}

/** A removable chip per picked file. */
export function AttachChips({ files = [], onChange, disabled }) {
  if (!files.length) return null;
  return (
    <div className="attach-picker">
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
