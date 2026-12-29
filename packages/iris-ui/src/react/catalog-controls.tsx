import type { UiNode } from "@shepherdjerred/iris-protocol/ui-nodes";
import { Pause, Play, RotateCcw } from "lucide-react";
import { createElement, type ReactNode } from "react";
import {
  propBoolean,
  propNumber,
  propOptionalNumber,
  propRecordArray,
  propString,
  propStringArray,
  renderChildren,
  type UiRenderContext,
} from "#src/react/node-props.ts";

function supportsBaseSelect(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("appearance", "base-select")
  );
}

function renderInputControl(
  node: UiNode,
  ctx: UiRenderContext,
): ReactNode | undefined {
  if (node.type === "Slider") {
    const label = propString(node.props, "label");
    const min = propNumber(node.props, "min", 0);
    const max = propNumber(node.props, "max", 100);
    const step = propNumber(node.props, "step", 1);
    const value = propNumber(node.props, "value", min);
    const unit = propString(node.props, "unit");
    return (
      <label className="iris-ui-field">
        <span className="iris-ui-field-row">
          <span>{label}</span>
          <strong>
            {value}
            {unit}
          </strong>
        </span>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => {
            ctx.dispatchEvent(node.id, "onChange", [
              Number(event.target.value),
            ]);
          }}
        />
      </label>
    );
  }

  if (node.type === "Toggle" || node.type === "Checkbox") {
    const label = propString(node.props, "label");
    const checked = propBoolean(node.props, "checked", false);
    return (
      <label className="iris-ui-checkbox">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => {
            ctx.dispatchEvent(node.id, "onChange", [event.target.checked]);
          }}
        />
        <span>{label}</span>
      </label>
    );
  }

  if (node.type === "TextInput") {
    const label = propString(node.props, "label");
    const value = propString(node.props, "value");
    const placeholder = propString(node.props, "placeholder");
    return (
      <label className="iris-ui-field">
        {label === "" ? null : <span>{label}</span>}
        <input
          type="text"
          className="iris-ui-input"
          value={value}
          placeholder={placeholder}
          onChange={(event) => {
            ctx.dispatchEvent(node.id, "onChange", [event.target.value]);
          }}
        />
      </label>
    );
  }

  return undefined;
}

function renderStepRail(node: UiNode, ctx: UiRenderContext): ReactNode {
  const label = propString(node.props, "label");
  const active =
    propString(node.props, "active") || propString(node.props, "value");
  const rawRecords = propRecordArray(node.props, "steps");
  const steps =
    rawRecords.length > 0
      ? rawRecords.map((item, idx) => {
          const id = propString(item, "id", String(idx));
          return {
            id,
            label: propString(item, "label", id),
          };
        })
      : propStringArray(node.props, "steps").map((step) => ({
          id: step,
          label: step,
        }));

  const activeIdx = Math.max(
    0,
    steps.findIndex((s) => s.id === active || s.label === active),
  );

  return (
    <div className="iris-ui-control-group">
      {label === "" ? null : (
        <span className="iris-ui-control-label">{label}</span>
      )}
      <div
        className="iris-ui-step-rail"
        role="group"
        aria-label={label || "Steps"}
        onKeyDown={(event) => {
          if (steps.length === 0) return;
          if (event.key === "ArrowRight") {
            event.preventDefault();
            const next = steps[(activeIdx + 1) % steps.length];
            if (next !== undefined)
              ctx.dispatchEvent(node.id, "onSelect", [next.id]);
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            const prev = steps[(activeIdx - 1 + steps.length) % steps.length];
            if (prev !== undefined)
              ctx.dispatchEvent(node.id, "onSelect", [prev.id]);
          }
        }}
      >
        {steps.map((step) => {
          const isSelected = step.id === active || step.label === active;
          return (
            <button
              key={step.id}
              type="button"
              className={
                isSelected
                  ? "iris-ui-pill-btn iris-ui-pill-active"
                  : "iris-ui-pill-btn"
              }
              aria-pressed={isSelected}
              onClick={() => {
                ctx.dispatchEvent(node.id, "onSelect", [step.id]);
                ctx.dispatchEvent(node.id, "onChange", [step.id]);
              }}
            >
              {step.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function renderPlaybackControls(node: UiNode, ctx: UiRenderContext): ReactNode {
  const playing = propBoolean(node.props, "playing", false);
  const time = propOptionalNumber(node.props, "time");
  const duration = propOptionalNumber(node.props, "duration");
  const unit = propString(node.props, "unit", "s");
  const events = new Set(node.events);

  return (
    <div
      className="iris-ui-playback"
      role="group"
      aria-label="Animation playback"
    >
      <button
        type="button"
        className="iris-ui-btn iris-ui-btn-primary iris-ui-playback-btn"
        onClick={() => {
          ctx.dispatchEvent(node.id, "onToggle", [!playing]);
        }}
      >
        {playing ? (
          <>
            <Pause size={13} aria-hidden="true" />
            <span>Pause</span>
          </>
        ) : (
          <>
            <Play size={13} aria-hidden="true" />
            <span>Play</span>
          </>
        )}
      </button>

      {events.has("onReset") ? (
        <button
          type="button"
          className="iris-ui-btn iris-ui-playback-btn"
          aria-label="Reset animation"
          onClick={() => {
            ctx.dispatchEvent(node.id, "onReset", []);
          }}
        >
          <RotateCcw size={13} aria-hidden="true" />
          <span>Reset</span>
        </button>
      ) : null}

      {time !== undefined && duration !== undefined && duration > 0 ? (
        <input
          type="range"
          className="iris-ui-playback-scrubber"
          aria-label="Animation timeline"
          min={0}
          max={duration}
          step={duration / 100}
          value={Math.min(duration, Math.max(0, time))}
          onChange={(event) => {
            ctx.dispatchEvent(node.id, "onSeek", [Number(event.target.value)]);
          }}
        />
      ) : null}

      {time === undefined ? null : (
        <span className="iris-ui-playback-time">
          {time.toFixed(1)}
          {duration === undefined ? unit : ` / ${duration.toFixed(1)}${unit}`}
        </span>
      )}
    </div>
  );
}

function renderChoiceControl(
  node: UiNode,
  ctx: UiRenderContext,
): ReactNode | undefined {
  if (node.type === "Select") {
    const label = propString(node.props, "label");
    const value = propString(node.props, "value");
    const rawOptions = propRecordArray(node.props, "options");
    const stringOptions =
      rawOptions.length === 0 ? propStringArray(node.props, "options") : [];
    return (
      <label className="iris-ui-field">
        {label === "" ? null : <span>{label}</span>}
        <select
          name={node.id}
          className="iris-ui-select iris-native-select"
          value={value}
          onChange={(event) => {
            ctx.dispatchEvent(node.id, "onChange", [event.target.value]);
          }}
        >
          {supportsBaseSelect() ? (
            <button type="button">{createElement("selectedcontent")}</button>
          ) : null}
          {rawOptions.map((opt) => {
            const optVal = propString(opt, "value");
            const optLabel = propString(opt, "label", optVal);
            return (
              <option key={optVal} value={optVal}>
                {optLabel}
              </option>
            );
          })}
          {stringOptions.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (node.type === "SegmentedControl") {
    const label = propString(node.props, "label");
    const value = propString(node.props, "value");
    const options = propStringArray(node.props, "options");
    return (
      <div className="iris-ui-control-group">
        {label === "" ? null : (
          <span className="iris-ui-control-label">{label}</span>
        )}
        <div
          className="iris-ui-segmented"
          role="group"
          aria-label={label || "Options"}
        >
          {options.map((option) => (
            <button
              key={option}
              type="button"
              className={
                option === value
                  ? "iris-ui-seg-btn iris-ui-seg-active"
                  : "iris-ui-seg-btn"
              }
              aria-pressed={option === value}
              onClick={() => {
                ctx.dispatchEvent(node.id, "onChange", [option]);
              }}
            >
              {option}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (node.type === "StepRail") return renderStepRail(node, ctx);
  if (node.type === "PlaybackControls")
    return renderPlaybackControls(node, ctx);
  return undefined;
}

export function renderControlNode(
  node: UiNode,
  ctx: UiRenderContext,
): ReactNode | undefined {
  const inputView = renderInputControl(node, ctx);
  if (inputView !== undefined) return inputView;

  const choiceView = renderChoiceControl(node, ctx);
  if (choiceView !== undefined) return choiceView;

  if (node.type === "Button") {
    const variant = propString(node.props, "variant", "secondary");
    const disabled = propBoolean(node.props, "disabled", false);
    const label = propString(node.props, "label");
    return (
      <button
        type="button"
        className={`iris-ui-btn iris-ui-btn-${variant}`}
        disabled={disabled}
        onClick={() => {
          ctx.dispatchEvent(node.id, "onClick", []);
        }}
      >
        {renderChildren(node, ctx) ?? label}
      </button>
    );
  }

  if (node.type === "Tabs") {
    return <div className="iris-ui-tabs">{renderChildren(node, ctx)}</div>;
  }
  if (node.type === "TabPanel") {
    const title = propString(node.props, "title");
    return (
      <div className="iris-ui-tabpanel">
        {title === "" ? null : <h4 className="iris-ui-heading">{title}</h4>}
        {renderChildren(node, ctx)}
      </div>
    );
  }
  if (node.type === "Accordion") {
    const title = propString(node.props, "title", "Details");
    const defaultOpen = propBoolean(node.props, "defaultOpen", false);
    return (
      <details className="iris-ui-accordion" open={defaultOpen}>
        <summary className="iris-ui-accordion-summary">{title}</summary>
        <div className="iris-ui-accordion-body">
          {renderChildren(node, ctx)}
        </div>
      </details>
    );
  }
  return undefined;
}
