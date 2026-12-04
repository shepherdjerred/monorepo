import { Volume2 } from "lucide-react";
import { Button, Section, Switch } from "@shepherdjerred/console-ui";
import { canVibrate } from "./haptics.ts";
import { playSample, useFeedbackPreference } from "./index.ts";
import { useReducedMotion } from "./motion.ts";
import { feedbackPreferences, type PreferenceKey } from "./preferences.ts";

function FeedbackSwitch({
  channel,
  title,
  detail,
}: {
  channel: PreferenceKey;
  title: string;
  detail: string;
}) {
  const on = useFeedbackPreference(channel);
  return (
    <Switch
      checked={on}
      label={title}
      hint={detail}
      onCheckedChange={(checked) => {
        feedbackPreferences.write(channel, checked);
      }}
    />
  );
}

/** Settings → Feedback: the per-device Sounds, Haptics and Motion switches. */
export function FeedbackSettings() {
  const sound = useFeedbackPreference("sound");
  const reduced = useReducedMotion();
  return (
    <Section
      title="Feedback"
      actions={
        <Button
          disabled={!sound || reduced}
          onClick={() => {
            playSample();
          }}
        >
          <Volume2 size={14} aria-hidden="true" />
          Play sample
        </Button>
      }
    >
      <div className="ui-section-body settings-body">
        <p className="muted">
          Short sounds, vibrations and subtle transitions confirm what you just
          did. They are set for this device.
        </p>
        <div className="ui-choices">
          <FeedbackSwitch
            channel="sound"
            title="Sounds"
            detail="Creating, completing, dropping a card, commenting, undoing and errors."
          />
          <FeedbackSwitch
            channel="haptics"
            title="Haptics"
            detail={
              canVibrate
                ? "Taps for selections, a firmer one for picking up and dropping cards, a pattern for errors."
                : "This browser cannot vibrate. Android browsers can; iOS Safari offers no vibration to websites."
            }
          />
          <FeedbackSwitch
            channel="motion"
            title="Motion"
            detail="Subtle fades, page view transitions and theme reveals. Rows and buttons never shift under the pointer."
          />
        </div>
        <p className="muted">
          {reduced
            ? "Your system asks for reduced motion, so sounds and haptics are silent and transitions stay off."
            : "Both stay silent whenever your system asks for reduced motion."}
        </p>
      </div>
    </Section>
  );
}
