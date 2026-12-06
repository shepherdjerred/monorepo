import { ChevronDown, ChevronUp } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

export function CardPaper({
  children,
  scrollable,
  title,
}: {
  children: ReactNode;
  scrollable: boolean;
  title: string;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const [direction, setDirection] = useState<"down" | "up" | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!scrollable || !el) return;
    const update = () => {
      const remaining = el.scrollHeight - el.clientHeight;
      if (remaining <= 1) setDirection(null);
      else setDirection(el.scrollTop >= remaining - 1 ? "up" : "down");
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    el.addEventListener("scroll", update);
    update();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [scrollable, children]);
  return (
    <>
      <div
        ref={ref}
        id={id}
        className="card-paper"
        tabIndex={direction ? 0 : undefined}
        aria-label={direction ? title + " text" : undefined}
        role={direction ? "region" : undefined}
      >
        {children}
      </div>
      {direction && (
        <button
          type="button"
          className="card-scroll"
          aria-controls={id}
          aria-label={
            direction === "up"
              ? "Return to start of card text"
              : "Read more card text"
          }
          onClick={() => {
            const el = ref.current;
            if (el)
              el.scrollTop =
                direction === "up" ? 0 : el.scrollTop + el.clientHeight * 0.85;
          }}
        >
          {direction === "up" ? <ChevronUp /> : <ChevronDown />}
        </button>
      )}
    </>
  );
}
