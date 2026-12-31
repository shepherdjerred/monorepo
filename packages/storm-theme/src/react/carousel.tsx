import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { StormLink } from "./link.tsx";

export type CarouselSlide = {
  readonly id: string;
  readonly title: string;
  readonly text?: ReactNode;
  /** Decorative background picture. */
  readonly image?: string;
  /** CSS `object-position` for the picture. */
  readonly imagePosition?: string;
  /** The picture's size in pixels, when known. */
  readonly imageSize?: { readonly width: number; readonly height: number };
  /** Decorative; drawn in an inventory slot. */
  readonly icon?: ReactNode;
  readonly action?: { readonly label: string; readonly href: string };
};

export type CarouselProps = {
  /** Names the carousel, such as "Highlights". */
  readonly label: string;
  readonly slides: readonly CarouselSlide[];
  /** Shown beside the controls: spaced elements, with `<b>` for figures. */
  readonly summary?: ReactNode;
};

function nearestSlide(track: HTMLElement): number {
  const middle = track.getBoundingClientRect().left + track.clientWidth / 2;
  let nearest = 0;
  let shortest = Infinity;
  for (const [index, slide] of [...track.children].entries()) {
    const box = slide.getBoundingClientRect();
    const distance = Math.abs(box.left + box.width / 2 - middle);
    if (distance < shortest) {
      shortest = distance;
      nearest = index;
    }
  }
  return nearest;
}

function scrollToSlide(
  track: HTMLElement,
  index: number,
  behavior: ScrollBehavior = "auto",
): void {
  const [first] = track.children;
  const slide = track.children[index];
  if (!(first instanceof HTMLElement) || !(slide instanceof HTMLElement))
    return;
  // An absolute position, so it stays right while another scroll is running.
  track.scrollTo({ left: slide.offsetLeft - first.offsetLeft, behavior });
}

function Arrow({ path }: { readonly path: string }): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

function Slide({
  slide,
  position,
  first,
}: {
  readonly slide: CarouselSlide;
  readonly position: string;
  /** The first slide's picture is what the page opens on. */
  readonly first: boolean;
}): ReactNode {
  const { title, text, image, imagePosition, imageSize, icon, action } = slide;
  return (
    <div
      className="stormSlide"
      role="group"
      aria-roledescription="slide"
      aria-label={position}
    >
      {image === undefined ? null : (
        <img
          loading={first ? "eager" : "lazy"}
          fetchPriority={first ? "high" : "auto"}
          width={imageSize?.width}
          height={imageSize?.height}
          src={image}
          alt=""
          style={{ objectPosition: imagePosition }}
        />
      )}
      <div className="stormSlideContent">
        {icon === undefined ? null : (
          <span className="stormSlot" aria-hidden="true">
            {icon}
          </span>
        )}
        <div className="stormSlideText">
          <h2>{title}</h2>
          {text === undefined ? null : <p>{text}</p>}
        </div>
        {action === undefined ? null : (
          <StormLink className="stormSlideAction" href={action.href}>
            {action.label}
          </StormLink>
        )}
      </div>
    </div>
  );
}

/**
 * A row of slides moved by swiping, scrolling, the arrows or the markers. It
 * never moves by itself, so it needs no pause control.
 */
export function Carousel({ label, slides, summary }: CarouselProps): ReactNode {
  const track = useRef<HTMLDivElement>(null);
  /** The slide a button is scrolling to, so quick presses add up. */
  const target = useRef<number | null>(null);
  const settled = useRef(0);
  const [scrolled, setCurrent] = useState(0);
  const [status, setStatus] = useState("");
  const count = slides.length;
  const current = Math.min(scrolled, count - 1);
  const empty = count === 0;

  function goTo(index: number): void {
    if (track.current === null) return;
    const next = (index + count) % count;
    target.current = next;
    setCurrent(next);
    scrollToSlide(track.current, next);
  }
  function step(by: number): void {
    goTo((target.current ?? current) + by);
  }

  const onScroll = useEffectEvent(() => {
    if (target.current === null && track.current !== null)
      setCurrent(nearestSlide(track.current));
  });
  const onSettled = useEffectEvent(() => {
    if (track.current === null) return;
    const index = nearestSlide(track.current);
    // An earlier scroll ended after a newer press.
    if (target.current !== null && target.current !== index) return;
    target.current = null;
    setCurrent(index);
    if (settled.current === index) return;
    settled.current = index;
    setStatus(
      `${String(index + 1)} of ${String(count)}: ${slides[index]?.title ?? ""}`,
    );
  });

  useEffect(() => {
    const element = track.current;
    if (element === null) return;
    const listeners = new AbortController();
    const options = { passive: true, signal: listeners.signal };
    const release = (): void => {
      target.current = null;
    };
    for (const name of ["pointerdown", "wheel", "touchstart", "keydown"])
      element.addEventListener(name, release, options);
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hasScrollEnd = "onscrollend" in globalThis;
    element.addEventListener(
      "scroll",
      () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          onScroll();
        });
        if (hasScrollEnd) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          onSettled();
        }, 120);
      },
      options,
    );
    element.addEventListener(
      "scrollend",
      () => {
        onSettled();
      },
      options,
    );
    const resize = new ResizeObserver(() => {
      scrollToSlide(element, target.current ?? settled.current, "instant");
    });
    resize.observe(element);
    return () => {
      listeners.abort();
      resize.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [empty]);

  if (empty) return null;
  return (
    <section
      className="stormCarousel"
      aria-roledescription="carousel"
      aria-label={label}
    >
      {count === 1 && summary === undefined ? null : (
        <div className="stormCarouselBar">
          <div className="stormCarouselSummary">{summary}</div>
          {count === 1 ? null : (
            <div className="stormCarouselControls">
              <button
                type="button"
                className="stormCarouselArrow"
                aria-label="Previous slide"
                onClick={() => {
                  step(-1);
                }}
              >
                <Arrow path="M10 3 5 8l5 5" />
              </button>
              <div
                className="stormCarouselMarkers"
                role="group"
                aria-label="Choose a slide"
              >
                {slides.map((slide, index) => (
                  <button
                    key={slide.id}
                    type="button"
                    aria-label={`${String(index + 1)}: ${slide.title}`}
                    aria-current={index === current ? "true" : undefined}
                    onClick={() => {
                      goTo(index);
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                className="stormCarouselArrow"
                aria-label="Next slide"
                onClick={() => {
                  step(1);
                }}
              >
                <Arrow path="m6 3 5 5-5 5" />
              </button>
            </div>
          )}
        </div>
      )}
      <div
        ref={track}
        className="stormCarouselTrack"
        role="group"
        aria-label={`${label}, slides`}
        tabIndex={count === 1 ? undefined : 0}
      >
        {slides.map((slide, index) => (
          <Slide
            key={slide.id}
            slide={slide}
            position={`${String(index + 1)} of ${String(count)}`}
            first={index === 0}
          />
        ))}
      </div>
      <span className="stormVisuallyHidden" role="status">
        {status}
      </span>
    </section>
  );
}
