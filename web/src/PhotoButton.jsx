import { useEffect, useRef, useState } from 'react';
import { cameraFiles, menuPosition } from './attach-files.js';
import { IconCamera, IconImage } from './icons.jsx';

/**
 * Camera button with two choices: take a photo now, or pick from the gallery (with `video`, clips too).
 * File inputs rather than getUserMedia, which needs a secure context the plain-HTTP tablet page isn't.
 */
export default function PhotoButton({ onPick, multiple = false, video = false, disabled, className = 'btn', label = 'Add a photo' }) {
  const button = useRef(null), menu = useRef(null), camera = useRef(null), gallery = useRef(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    const dialog = menu.current;
    const place = () => {
      const { left, top } = menuPosition(button.current.getBoundingClientRect(), dialog.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight });
      dialog.style.left = `${left}px`;
      dialog.style.top = `${top}px`;
    };
    dialog.showModal();
    place();
    // Opening the menu closes the on-screen keyboard, which resizes the app and moves the button.
    const resized = new ResizeObserver(place);
    resized.observe(button.current.closest('.app') ?? document.body);
    return () => {
      resized.disconnect();
      dialog.close();
    };
  }, [open]);

  const choose = (input) => {
    setOpen(false);
    input.current.click();
  };
  const picked = (event, convert = (files) => files) => {
    const files = convert([...(event.target.files ?? [])]);
    event.target.value = '';
    if (files.length) onPick(files);
  };

  return (
    <>
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden aria-label="Take a photo"
        onChange={(event) => picked(event, (files) => cameraFiles(files))} />
      <input ref={gallery} type="file" accept={video ? 'image/*,video/*' : 'image/*'} multiple={multiple} hidden aria-label="Choose from the gallery"
        onChange={(event) => picked(event)} />
      <button ref={button} type="button" className={`photo-btn ${className}`} disabled={disabled}
        aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <IconCamera />
      </button>
      {open && (
        <dialog ref={menu} className="photo-menu" aria-label={label}
          onCancel={(event) => { event.preventDefault(); setOpen(false); }}
          onClick={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) setOpen(false); }}>
          <button type="button" className="btn" onClick={() => choose(camera)}><IconCamera /> Take photo</button>
          <button type="button" className="btn" onClick={() => choose(gallery)}><IconImage /> Gallery</button>
        </dialog>
      )}
    </>
  );
}
