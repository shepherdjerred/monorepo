import { Button, Dialog, SearchField } from "@shepherdjerred/console-ui";
import { BookOpen } from "lucide-react";
import { useState } from "react";

const definitions = [
  [
    "Pull request (PR)",
    "A proposed code change. Select a PR to see its checks, owner and next step.",
  ],
  [
    "Stack",
    "PRs built on each other. Hub keeps the ordered stack together during testing and retries.",
  ],
  [
    "Batch (MB)",
    "One submission to the queue, containing a single PR or an ordered stack.",
  ],
  [
    "Merge train (MT)",
    "Hub automatically groups submissions and tests their combined changes against main. Groups can check in parallel. Only one can merge at a time.",
  ],
  [
    "Revision and base",
    "A revision identifies an exact version of the code. The base is the version of main used for testing. When main changes a passing group may need another run.",
  ],
  [
    "Checks (CI)",
    "Automated tests before merging and again on main. The next routine merge waits for required main checks to pass and the publishing process to start when required.",
  ],
  [
    "Split (bisect)",
    "After a shared failure Hub can test smaller groups separately. Testing a suspected change alone helps establish whether it fails independently.",
  ],
  [
    "Merge (landing)",
    "Adding verified changes to the shared main branch. An unconfirmed result pauses further merges while Hub checks GitHub.",
  ],
  [
    "Published",
    "The exact main run passed and registered with Delivery. Each service deploys separately.",
  ],
  [
    "Agent",
    "A coding session linked to a pull request. An inferred owner is a likely match based on evidence such as a shared branch.",
  ],
] as const;
export function Glossary() {
  const [term, set] = useState("");
  const results = definitions.filter((d) =>
    d.join(" ").toLowerCase().includes(term.trim().toLowerCase()),
  );
  return (
    <Dialog
      title="How the merge queue works"
      trigger={
        <Button>
          <BookOpen size={14} aria-hidden />
          Glossary
        </Button>
      }
      onOpenChange={(open) => {
        if (!open) set("");
      }}
    >
      <SearchField
        label="Search glossary"
        placeholder="Search terms"
        value={term}
        onChange={(e) => {
          set(e.target.value);
        }}
      />
      <dl className="mq-dict">
        {results.map(([label, description]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{description}</dd>
          </div>
        ))}
      </dl>
      {results.length === 0 ? <p>No matching terms.</p> : null}
    </Dialog>
  );
}
