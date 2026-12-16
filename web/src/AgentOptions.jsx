const STORAGE_KEY = 'sketchpad.modelChoice';

export function readChoices() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
  } catch {
    return {};
  }
}

export function rememberChoice(agent, choice) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readChoices(), [agent]: choice }));
  } catch {
    // The choice still applies to the run when browser storage is unavailable.
  }
}

export function resolveChoice(models, choice) {
  const model = models.find((option) => option.id === (choice?.model ?? ''));
  return {
    model: model?.id ?? '',
    effort: model?.efforts.includes(choice?.effort) ? choice.effort : '',
  };
}

export function hasOptions(models) {
  return models.length > 1 || models.some((model) => model.efforts.length > 0);
}

export default function AgentOptions({ models, choice, onChange, disabled }) {
  if (!hasOptions(models)) return null;
  const efforts = models.find((option) => option.id === choice.model)?.efforts ?? [];
  return (
    <div className="pickers">
      <label>
        Model
        <select aria-label="Model" value={choice.model} disabled={disabled}
          onChange={(event) => onChange(resolveChoice(models, { ...choice, model: event.target.value }))}>
          {models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
        </select>
      </label>
      {models.some((model) => model.efforts.length > 0) && <label>
        Effort
        <select aria-label="Effort" value={choice.effort} disabled={disabled || !efforts.length}
          onChange={(event) => onChange({ ...choice, effort: event.target.value })}>
          <option value="">Default</option>
          {efforts.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
        </select>
      </label>}
    </div>
  );
}
