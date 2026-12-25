/**
 * Names the browser tab. React puts this title ahead of the one in index.html,
 * which shows again while a page is still loading its name.
 */
export function PageTitle(props: { readonly name: string | undefined }) {
  return props.name === undefined ? null : (
    <title>{`${props.name} | Orange`}</title>
  );
}
