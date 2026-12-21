import { Sparkles, UserPlus } from "lucide-react";
import { Badge } from "@scout-for-lol/design-system/components/badge";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scout-for-lol/design-system/components/card";
import { OnboardingShell } from "#src/components/onboarding/onboarding-shell.tsx";
import type { SetupMode } from "#src/lib/onboarding/onboarding-steps.ts";

/**
 * Mode picker shown right after a server is selected. Replaces the static
 * concepts screen with two immediate setup paths: Automatic (50-match social
 * graph discovery) and Manual (add players one by one).
 */
export function OnboardingModeStep(props: {
  onSelectMode: (mode: SetupMode) => void;
  onBack: () => void;
  onSkip: () => void;
}) {
  return (
    <OnboardingShell
      step="choose-mode"
      title="Choose how to set up Scout"
      description="Let Scout discover your squad from your recent games, or add players manually."
      onSkip={props.onSkip}
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Card className="flex flex-col border-scout-brand/60">
            <CardHeader className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-scout-brand">
                  <Sparkles className="size-4" aria-hidden="true" />
                  <CardTitle className="text-base">Automatic Setup</CardTitle>
                </span>
                <Badge variant="default">Recommended</Badge>
              </div>
              <CardDescription>
                Enter your Riot ID — we&apos;ll scan your last 50 games to find
                your squad automatically
              </CardDescription>
            </CardHeader>
            <CardContent className="mt-auto pt-0">
              <Button
                type="button"
                className="w-full"
                onClick={() => {
                  props.onSelectMode("auto");
                }}
              >
                Start Automatic Setup
              </Button>
            </CardContent>
          </Card>

          <Card className="flex flex-col">
            <CardHeader className="space-y-2">
              <div className="flex items-center gap-1.5">
                <UserPlus
                  className="size-4 text-scout-subtle"
                  aria-hidden="true"
                />
                <CardTitle className="text-base">Manual Setup</CardTitle>
              </div>
              <CardDescription>Add players one by one</CardDescription>
            </CardHeader>
            <CardContent className="mt-auto pt-0">
              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={() => {
                  props.onSelectMode("manual");
                }}
              >
                Start Manual Setup
              </Button>
            </CardContent>
          </Card>
        </div>

        <div className="flex items-center justify-between">
          <Button type="button" variant="ghost" onClick={props.onBack}>
            ← Back
          </Button>
        </div>
      </div>
    </OnboardingShell>
  );
}
