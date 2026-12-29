/** Messages waiting for the agent to be free. They send in order after a run finishes normally. */
export default function QueueList({ queue = [], onRemove }) {
  if (!queue.length) return null;
  return (
    <ul className="queue-list" aria-label="Queued messages">
      {queue.map((item, index) => (
        <li key={item.id}>
          <span><b>{index === 0 ? 'Next' : `Queued ${index + 1}`}{item.goal ? ' goal' : ''}</b> {item.text || `${item.files.length} file(s)`}
            {item.image && <small> + sketch</small>}
            {item.text && item.files.length > 0 && <small> + {item.files.length} file(s)</small>}</span>
          <button type="button" className="btn small" aria-label="Remove queued message" onClick={() => onRemove(item.id)}>Remove</button>
        </li>
      ))}
    </ul>
  );
}
