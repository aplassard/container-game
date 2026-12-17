import { useEffect, useState } from "react";
import { capitalize, playerColor } from "../game/seats.js";
import { Icon } from "./Icon.js";

export interface PiSeat {
  seat: number;
  model: string;
  reasoning: string;
  scripted: boolean;
}

export interface Model {
  id: string;
  name: string;
  tools: boolean | null;
  reasoning: boolean | null;
}

function KeyField({
  seat,
  placeholder,
  required = false,
}: {
  seat: number;
  placeholder: string;
  required?: boolean;
}) {
  return (
    <label>
      {seat === 0 ? "Shared OpenRouter API key" : "OpenRouter API key"}
      <input
        type="password"
        data-key-seat={seat}
        placeholder={placeholder}
        autoComplete="off"
        required={required}
        pattern="[!-~]+"
        maxLength={512}
      />
    </label>
  );
}

export function PiSettings({
  seats,
  update,
  hasKey,
  defaultModel,
  savedNames,
  loadModels,
}: {
  seats: PiSeat[];
  update: (p: PiSeat) => void;
  hasKey: boolean;
  defaultModel: string;
  savedNames: string[] | undefined;
  loadModels: () => Promise<Model[]>;
}) {
  const [models, setModels] = useState<Model[] | null>(null);
  const live = seats.some((p) => !p.scripted);
  const multiple = seats.length > 1;
  useEffect(() => {
    if (!live || savedNames) return;
    let cancelled = false;
    void loadModels()
      .then((rows) => {
        if (!cancelled) setModels(rows);
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      });
    return () => {
      cancelled = true;
    };
  }, [loadModels, live, savedNames]);
  return (
    <section className="setup-pi">
      <h2>Pi settings</h2>
      {live && (
        <>
          <small>
            OpenRouter may charge for each move. Keys entered here are only used for this session.
          </small>
          {!savedNames && (
            <>
              <small>
                {models === null
                  ? "Loading OpenRouter models…"
                  : models.length
                    ? `Search ${models.length} models or paste an ID. Leave blank for ${defaultModel}.`
                    : `Catalog unavailable. Enter a model ID or leave blank for ${defaultModel}.`}
              </small>
              <datalist id="openrouter-models">
                {models?.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.name}
                  </option>
                ))}
              </datalist>
            </>
          )}
          {multiple && (
            <div className="setup-shared">
              <KeyField
                seat={0}
                placeholder={
                  hasKey ? "Use key from environment" : "Optional if each seat has a key"
                }
              />
              <small>Each Pi can use this key or its own.</small>
            </div>
          )}
        </>
      )}
      {seats.map((p, i) => {
        const name = savedNames?.[p.seat] ?? (multiple ? `Pi ${i + 1}` : "Pi");
        const label = `${name} · Opponent ${p.seat}`;
        const model = models?.find((m) => m.id === (p.model.trim() || defaultModel));
        return (
          <section key={p.seat} className="setup-pi-seat" aria-label={label}>
            <div className="setup-heading">
              <strong style={{ color: playerColor(p.seat) }}>
                <Icon name="sail" />
                {label}
              </strong>
              <label>
                <input
                  type="checkbox"
                  checked={p.scripted}
                  onChange={(e) => update({ ...p, scripted: e.target.checked })}
                />{" "}
                Use scripted stand-in
              </label>
            </div>
            {!p.scripted && (
              <>
                <div className="setup-credentials">
                  <label>
                    Model
                    <input
                      type="search"
                      list="openrouter-models"
                      placeholder={defaultModel}
                      value={p.model}
                      onChange={(e) => update({ ...p, model: e.target.value })}
                      maxLength={256}
                      pattern=".+/.+"
                      title="Enter an OpenRouter model ID such as provider/model"
                      autoComplete="off"
                      spellCheck={false}
                      readOnly={!!savedNames}
                    />
                  </label>
                  <label>
                    Reasoning
                    <select
                      disabled={!!savedNames}
                      value={p.reasoning}
                      onChange={(e) => update({ ...p, reasoning: e.target.value })}
                    >
                      {["off", "low", "medium", "high"].map((level) => (
                        <option key={level} value={level}>
                          {capitalize(level)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <KeyField
                    seat={p.seat}
                    required={!multiple && !hasKey}
                    placeholder={
                      multiple ? "Use shared key" : hasKey ? "Use key from environment" : "sk-or-…"
                    }
                  />
                </div>
                {models?.length && p.model.trim() && !model ? (
                  <small className="setup-warning">
                    This ID isn’t in the catalog. Check the spelling before you start.
                  </small>
                ) : null}
                {model?.tools === false && (
                  <small className="setup-warning">
                    This model doesn’t list tool calling. Pi needs it to make moves and may end up
                    passing.
                  </small>
                )}
                {model?.reasoning === false && p.reasoning !== "off" && (
                  <small className="setup-warning">
                    This model doesn’t list reasoning support. The setting may be ignored.
                  </small>
                )}
              </>
            )}
          </section>
        );
      })}
    </section>
  );
}
