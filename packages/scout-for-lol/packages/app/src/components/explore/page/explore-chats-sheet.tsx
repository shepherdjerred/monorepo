import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@scout-for-lol/design-system/components/overlays/sheet";
import { ExploreNavigationSection } from "#src/components/explore/explore-navigation-section.tsx";

/** Every chat, over the page: "See all", and the list on a phone. */
export function ExploreChatsSheet(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly activeId: string | null;
}) {
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent
        aria-describedby={undefined}
        className="flex flex-col gap-5 !pb-0"
      >
        <SheetTitle className="font-display text-2xl font-bold">
          Chats
        </SheetTitle>
        <div className="min-h-0 flex-1">
          <ExploreNavigationSection
            activeId={props.activeId}
            onOpened={() => {
              props.onOpenChange(false);
            }}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
