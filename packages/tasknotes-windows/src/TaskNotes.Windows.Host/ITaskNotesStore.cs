namespace TaskNotes.Windows.Host
{
    /// <summary>Portable async facade consumed by Windows presentation models.</summary>
    public interface ITaskNotesStore : IAsyncDisposable
    {
        /// <summary>Occurs after a new immutable state snapshot is published.</summary>
        event EventHandler? StateChanged;

        /// <summary>Gets the latest immutable state snapshot.</summary>
        TaskNotesState State { get; }

        /// <summary>Restores cached state and synchronizes the configured server.</summary>
        Task InitializeAsync(
            string? serverUrl,
            string? token,
            CancellationToken cancellationToken = default
        );

        /// <summary>Replaces server configuration and synchronizes.</summary>
        Task ReconfigureAsync(
            string? serverUrl,
            string? token,
            CancellationToken cancellationToken = default
        );

        /// <summary>Replaces server configuration, optionally allowing unsynced local changes to be discarded when switching servers.</summary>
        Task ReconfigureAsync(
            string? serverUrl,
            string? token,
            bool allowDiscardPendingOutbox,
            CancellationToken cancellationToken = default
        );

        /// <summary>Runs an explicit synchronization pass.</summary>
        Task RefreshAsync(CancellationToken cancellationToken = default);

        /// <summary>Selects the active task projection.</summary>
        Task SetQueryAsync(TaskListQuery query, CancellationToken cancellationToken = default);

        /// <summary>Previews natural-language task input.</summary>
        Task<QuickAddPreview> PreviewQuickAddAsync(
            string input,
            CancellationToken cancellationToken = default
        );

        /// <summary>Adds a task in the current context.</summary>
        Task AddAsync(
            string input,
            TaskListQuery context,
            CancellationToken cancellationToken = default
        );

        /// <summary>Updates every editable task field.</summary>
        Task UpdateTaskAsync(TaskEditInput input, CancellationToken cancellationToken = default);

        /// <summary>Deletes one task.</summary>
        Task DeleteTaskAsync(string taskId, CancellationToken cancellationToken = default);

        /// <summary>Sets an absolute task status.</summary>
        Task SetStatusAsync(
            string taskId,
            string status,
            CancellationToken cancellationToken = default
        );

        /// <summary>Sets task or occurrence completion.</summary>
        Task SetCompletionAsync(
            string taskId,
            bool completed,
            CancellationToken cancellationToken = default
        );

        /// <summary>Completes a task group as one undo entry.</summary>
        Task CompleteTasksAsync(
            IReadOnlyList<string> taskIds,
            CancellationToken cancellationToken = default
        );

        /// <summary>Restores the latest completion entry.</summary>
        Task UndoCompletionAsync(CancellationToken cancellationToken = default);

        /// <summary>Schedules multiple tasks.</summary>
        Task ScheduleTasksAsync(
            IReadOnlyList<string> taskIds,
            string? scheduled,
            CancellationToken cancellationToken = default
        );

        /// <summary>Changes priority for multiple tasks.</summary>
        Task PrioritizeTasksAsync(
            IReadOnlyList<string> taskIds,
            string priority,
            CancellationToken cancellationToken = default
        );

        /// <summary>Deletes multiple tasks.</summary>
        Task DeleteTasksAsync(
            IReadOnlyList<string> taskIds,
            CancellationToken cancellationToken = default
        );

        /// <summary>Creates a saved view from a query.</summary>
        Task<SavedViewDefinition> CreateSavedViewAsync(
            string name,
            string symbol,
            string tint,
            bool favorite,
            TaskListQuery query,
            CancellationToken cancellationToken = default
        );

        /// <summary>Updates saved-view metadata and query documents.</summary>
        Task UpdateSavedViewAsync(
            SavedViewDefinition view,
            CancellationToken cancellationToken = default
        );

        /// <summary>Duplicates a saved view.</summary>
        Task<SavedViewDefinition> DuplicateSavedViewAsync(
            string viewId,
            CancellationToken cancellationToken = default
        );

        /// <summary>Deletes a saved view.</summary>
        Task DeleteSavedViewAsync(string viewId, CancellationToken cancellationToken = default);

        /// <summary>Moves a saved view.</summary>
        Task MoveSavedViewAsync(
            string viewId,
            int index,
            CancellationToken cancellationToken = default
        );

        /// <summary>Restores default saved views.</summary>
        Task RestoreDefaultSavedViewsAsync(CancellationToken cancellationToken = default);

        /// <summary>Retries a parked mutation.</summary>
        Task RetryParkedMutationAsync(
            string mutationId,
            CancellationToken cancellationToken = default
        );

        /// <summary>Discards a parked mutation.</summary>
        Task DiscardParkedMutationAsync(
            string mutationId,
            CancellationToken cancellationToken = default
        );

        /// <summary>Creates a new project with optional color, favorite flag, and parent.</summary>
        Task<string> CreateProjectAsync(
            string name,
            string? color = null,
            bool isFavorite = false,
            string? parentId = null,
            CancellationToken cancellationToken = default
        );

        /// <summary>Updates project metadata (name, color, favorite, parent, or archive state).</summary>
        Task UpdateProjectAsync(
            string projectId,
            string? name = null,
            string? color = null,
            bool? isFavorite = null,
            string? parentId = null,
            bool? isArchived = null,
            CancellationToken cancellationToken = default
        );

        /// <summary>Deletes a non-Inbox project.</summary>
        Task DeleteProjectAsync(string projectId, CancellationToken cancellationToken = default);

        /// <summary>Creates a new section within a project.</summary>
        Task<string> CreateSectionAsync(
            string projectId,
            string name,
            double? sectionOrder = null,
            CancellationToken cancellationToken = default
        );

        /// <summary>Updates section metadata (name, order, or archive state).</summary>
        Task UpdateSectionAsync(
            string sectionId,
            string? name = null,
            double? sectionOrder = null,
            bool? isArchived = null,
            CancellationToken cancellationToken = default
        );

        /// <summary>Deletes a section and unassigns its tasks.</summary>
        Task DeleteSectionAsync(string sectionId, CancellationToken cancellationToken = default);

        /// <summary>Creates a new label.</summary>
        Task<string> CreateLabelAsync(
            string name,
            string? color = null,
            bool isFavorite = false,
            CancellationToken cancellationToken = default
        );

        /// <summary>Updates label metadata (name, color, favorite).</summary>
        Task UpdateLabelAsync(
            string labelId,
            string? name = null,
            string? color = null,
            bool? isFavorite = null,
            CancellationToken cancellationToken = default
        );

        /// <summary>Deletes a label and removes it from tasks.</summary>
        Task DeleteLabelAsync(string labelId, CancellationToken cancellationToken = default);

        /// <summary>Moves one or more tasks (and their subtasks) to a project and optional section.</summary>
        Task MoveTasksAsync(
            IReadOnlyList<string> taskIds,
            string targetProjectId,
            string? targetSectionId = null,
            string? targetParentId = null,
            double? childOrder = null,
            CancellationToken cancellationToken = default
        );

        /// <summary>Creates a subtask nested under an existing parent task.</summary>
        Task<string> AddSubtaskAsync(
            string parentTaskId,
            string title,
            CancellationToken cancellationToken = default
        );

        /// <summary>Appends a comment (and optional file attachment) to a task.</summary>
        Task<FacetCommentItem> AddCommentAsync(
            string taskId,
            string body,
            string? fileName = null,
            byte[]? attachmentBytes = null,
            CancellationToken cancellationToken = default
        );

        /// <summary>Deletes a comment from a task.</summary>
        Task DeleteCommentAsync(
            string taskId,
            string commentId,
            CancellationToken cancellationToken = default
        );

        /// <summary>Downloads an attachment's raw bytes from the configured server.</summary>
        Task<byte[]> DownloadAttachmentAsync(
            string taskId,
            string commentId,
            CancellationToken cancellationToken = default
        );

        /// <summary>Disconnects from the configured server and clears local cache, guarding unsynced outbox items unless confirmed.</summary>
        Task DisconnectAsync(
            bool allowDiscardPendingOutbox = false,
            CancellationToken cancellationToken = default
        );
    }
}
