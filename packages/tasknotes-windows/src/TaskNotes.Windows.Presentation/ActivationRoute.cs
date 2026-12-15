namespace TaskNotes.Windows.Presentation
{
    /// <summary>A parsed tasknotes activation that does not depend on WinUI.</summary>
    public sealed record ActivationRoute(string Action, string? Value, string? Query)
    {
        /// <summary>Maps a navigation activation to its shell route without re-decoding <see cref="Value"/>.</summary>
        public string? ToNavigationRoute() =>
            Action switch
            {
                "inbox" or "today" or "upcoming" or "browse" or "completed" or "settings" => Action,
                "board" or "kanban" => "board",
                "projects" when Value is not null => $"project:{Value}",
                "contexts" when Value is not null => $"context:{Value}",
                "tags" when Value is not null => $"tag:{Value}",
                "saved-views" when Value is not null => $"saved:{Value}",
                _ => null,
            };
    }

    /// <summary>Parses every supported tasknotes URI into a portable activation.</summary>
    public static class ActivationRouteParser
    {
        /// <summary>Parses a tasknotes URI and rejects unknown routes.</summary>
        public static ActivationRoute Parse(Uri uri)
        {
            ArgumentNullException.ThrowIfNull(uri);
            if (!string.Equals(uri.Scheme, "tasknotes", StringComparison.OrdinalIgnoreCase))
            {
                throw new ArgumentException(
                    "TaskNotes activation requires the tasknotes URI scheme.",
                    nameof(uri)
                );
            }

            string action = uri.Host.ToUpperInvariant();
            string? value = uri
                .AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries)
                .FirstOrDefault();
            string? query = QueryParameter(uri, action == "QUICK-ADD" ? "text" : "q");
            return action switch
            {
                "INBOX" => new ActivationRoute("inbox", value, query),
                "TODAY" => new ActivationRoute("today", value, query),
                "UPCOMING" => new ActivationRoute("upcoming", value, query),
                "BROWSE" => new ActivationRoute("browse", value, query),
                "COMPLETED" => new ActivationRoute("completed", value, query),
                "BOARD" or "KANBAN" => new ActivationRoute("board", value, query),
                "SETTINGS" => new ActivationRoute("settings", value, query),
                "SEARCH" => new ActivationRoute("search", value, query),
                "QUICK-ADD" => new ActivationRoute("quick-add", value, query),
                // Singular and plural entity hosts match the cross-platform vocabulary
                // emitted by Apple, Web, and Windows clients.
                "TASK" or "TASKS" when value is not null => new ActivationRoute(
                    "tasks",
                    Uri.UnescapeDataString(value),
                    query
                ),
                "PROJECT" or "PROJECTS" when value is not null => new ActivationRoute(
                    "projects",
                    Uri.UnescapeDataString(value),
                    query
                ),
                "CONTEXT" or "CONTEXTS" when value is not null => new ActivationRoute(
                    "contexts",
                    Uri.UnescapeDataString(value),
                    query
                ),
                "LABEL" or "LABELS" or "TAG" or "TAGS" when value is not null =>
                    new ActivationRoute("tags", Uri.UnescapeDataString(value), query),
                "FILTER" or "FILTERS" or "VIEW" or "SAVED-VIEWS" when value is not null =>
                    new ActivationRoute("saved-views", Uri.UnescapeDataString(value), query),
                "DIAGNOSTICS" => new ActivationRoute("diagnostics", value, query),
                _ => throw new ArgumentException(
                    $"Unsupported TaskNotes route '{action}'.",
                    nameof(uri)
                ),
            };
        }

        private static string? QueryParameter(Uri uri, string name)
        {
            foreach (
                string component in uri
                    .Query.TrimStart('?')
                    .Split('&', StringSplitOptions.RemoveEmptyEntries)
            )
            {
                string[] pair = component.Split('=', 2);
                if (
                    Uri.UnescapeDataString(pair[0]).Equals(name, StringComparison.OrdinalIgnoreCase)
                )
                {
                    return pair.Length == 2
                        ? Uri.UnescapeDataString(pair[1].Replace('+', ' '))
                        : string.Empty;
                }
            }
            return null;
        }
    }
}
