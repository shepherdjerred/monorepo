import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { clsx } from "clsx";

export type ButtonVariant = "default" | "primary" | "danger";

export type ButtonProps = Omit<ButtonPrimitive.Props, "className"> & {
  /** `primary` fills with the accent; `danger` is for destructive actions. */
  readonly variant?: ButtonVariant;
  readonly className?: string;
};

/**
 * The 28px pressable button. Lucide icons inside it pick up the muted
 * colour. For a link styled as a button use `ButtonLink`: Base UI puts
 * `role="button"` on a `render={<a/>}` anchor, which breaks link semantics.
 */
export function Button({
  variant = "default",
  className,
  ...props
}: ButtonProps): React.JSX.Element {
  return (
    <ButtonPrimitive
      {...props}
      className={clsx("ui-btn", className)}
      data-variant={variant}
      data-size="compact"
    />
  );
}
