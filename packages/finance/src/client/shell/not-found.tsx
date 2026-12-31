import { Link } from "@tanstack/react-router";

export function NotFound() {
  return (
    <div className="page">
      <h1>There is no page here</h1>
      <p className="sub">The address may be old or mistyped.</p>
      <Link to="/" className="button primary">
        See this month
      </Link>
    </div>
  );
}
