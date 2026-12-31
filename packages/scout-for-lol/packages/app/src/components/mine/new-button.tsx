import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@scout-for-lol/design-system/components/overlays/dropdown-menu";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { ChevronDown } from "lucide-react";
import { Link } from "react-router";
import { useCreatableServers } from "#src/hooks/use-creatable-servers.ts";

/**
 * "New competition" or "New report", which opens the server's own form. It asks
 * which server when there is more than one, and is absent when there is none.
 */
export function NewButton(props: {
  resource: "competitions" | "reports";
  label: string;
  /** Beside another action it is the second one; on its own it leads. */
  secondary?: boolean;
}) {
  const servers = useCreatableServers(props.resource);
  const [first] = servers;
  if (first === undefined) return null;
  const className = chipVariants({
    variant: props.secondary === true ? "default" : "go",
  });
  if (servers.length === 1) {
    return (
      <Link to={`/g/${first.id}/${props.resource}/new`} className={className}>
        {props.label}
      </Link>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={className}>
        {props.label}
        <ChevronDown aria-hidden="true" size={16} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {servers.map((server) => (
          <DropdownMenuItem key={server.id} asChild>
            <Link to={`/g/${server.id}/${props.resource}/new`}>
              {server.name}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
