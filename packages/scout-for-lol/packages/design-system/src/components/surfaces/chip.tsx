import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentPropsWithRef, HTMLAttributes } from "react";
import { cn } from "#src/lib/cn.ts";

export const chipVariants = cva("scout-chip", {
  variants: {
    variant: {
      default: "",
      ghost: "scout-chip--ghost",
      float: "scout-chip--float",
      go: "scout-chip--go",
    },
  },
  defaultVariants: { variant: "default" },
});

type ChipBaseProps = VariantProps<typeof chipVariants> & {
  /**
   * The chip is the selected one of its set. A button reports it as
   * `aria-pressed`; a link reports it as `aria-current`, because a link is
   * navigation, not a toggle.
   */
  pressed?: boolean;
};

export type ChipButtonProps = ChipBaseProps &
  ComponentPropsWithRef<"button"> & { href?: undefined };

export type ChipLinkProps = ChipBaseProps &
  ComponentPropsWithRef<"a"> & { href: string };

export type ChipProps = ChipButtonProps | ChipLinkProps;

/**
 * A pill for a filter, a toggle or an action. Renders a `button` unless it is
 * given an `href`, in which case it renders an `a`.
 */
export function Chip(props: ChipProps) {
  if (props.href !== undefined) {
    const { children, className, pressed, variant, ...rest } = props;
    return (
      <a
        {...rest}
        className={cn(chipVariants({ variant }), className)}
        aria-current={pressed === true ? "true" : rest["aria-current"]}
      >
        {children}
      </a>
    );
  }
  const {
    children,
    className,
    pressed,
    type = "button",
    variant,
    ...rest
  } = props;
  const buttonClassName = cn(chipVariants({ variant }), className);
  const ariaPressed = pressed ?? rest["aria-pressed"];
  if (type === "submit") {
    return (
      <button
        {...rest}
        type="submit"
        className={buttonClassName}
        aria-pressed={ariaPressed}
      >
        {children}
      </button>
    );
  }
  if (type === "reset") {
    return (
      <button
        {...rest}
        type="reset"
        className={buttonClassName}
        aria-pressed={ariaPressed}
      >
        {children}
      </button>
    );
  }
  return (
    <button
      {...rest}
      type="button"
      className={buttonClassName}
      aria-pressed={ariaPressed}
    >
      {children}
    </button>
  );
}

/** A small disc inside a chip, such as a champion face or a tier crest. */
export function ChipLane({
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn("scout-chip__lane", className)} {...props} />;
}
