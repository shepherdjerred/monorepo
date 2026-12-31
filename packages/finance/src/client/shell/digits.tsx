/**
 * A number for a table column. Only its digits get equal widths: the font also
 * makes a comma, a point and a percent sign as wide as a digit, which leaves
 * holes in "$1,193".
 */
export function Digits({ children }: { readonly children: string }) {
  return children.split(/(\d+)/u).map((part, index) =>
    index % 2 === 0 ? (
      part
    ) : (
      <span key={index} className="digits">
        {part}
      </span>
    ),
  );
}
