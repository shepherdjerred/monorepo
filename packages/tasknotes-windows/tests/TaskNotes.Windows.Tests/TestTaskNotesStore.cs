using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.Tests
{
    internal class TestTaskNotesStore : ITaskNotesStore, IFacetDependencyEditorStore
    {
        internal Func<
            string,
            CancellationToken,
            Task<DependencyEditorMetadata>
        >? DependencyMetadata { get; set; }

        public Task<DependencyEditorMetadata> ReadDependencyEditorMetadataAsync(
            string profileId,
            CancellationToken cancellationToken = default
        ) =>
            DependencyMetadata?.Invoke(profileId, cancellationToken)
            ?? Task.FromResult(
                new DependencyEditorMetadata(
                    ["FINISHTOSTART", "STARTTOSTART", "FINISHTOFINISH", "STARTTOFINISH"],
                    null
                )
            );

        internal int AddCount { get; private set; }
        internal int DeleteCount { get; private set; }
        internal int RefreshCount { get; private set; }
        internal int UndoCount { get; private set; }
        internal int SetStatusCount { get; private set; }
        internal int SetCompletionCount { get; private set; }
        internal int CompleteCount { get; private set; }
        internal int ScheduleCount { get; private set; }
        internal int PrioritizeCount { get; private set; }
        internal int DeleteManyCount { get; private set; }
        internal int ParkedCount { get; private set; }
        internal string? LastAddedInput { get; private set; }
        internal TaskListQuery? LastAddContext { get; private set; }
        internal TaskListQuery? LastQuery { get; private set; }
        internal TaskEditInput? LastEdit { get; private set; }
        internal Func<TaskEditInput, CancellationToken, Task>? Update { get; set; }
        internal string? LastDeletedId { get; private set; }
        internal QuickAddPreview Preview { get; set; } =
            new("Preview", null, "normal", [], [], [], null);
        internal Func<string?, string?, CancellationToken, Task>? Reconfigure { get; set; }
        internal Func<
            string,
            CancellationToken,
            Task<QuickAddPreview>
        >? PreviewOperation { get; set; }
        internal Func<string, TaskListQuery, CancellationToken, Task>? AddOperation { get; set; }

        public event EventHandler? StateChanged;

        public TaskNotesState State { get; internal set; } = TaskNotesState.Unconfigured;

        internal void Publish(TaskNotesState state)
        {
            State = state;
            StateChanged?.Invoke(this, EventArgs.Empty);
        }

        public Task InitializeAsync(
            string? serverUrl,
            string? token,
            CancellationToken cancellationToken = default
        ) => Task.CompletedTask;

        public Task ReconfigureAsync(
            string? serverUrl,
            string? token,
            CancellationToken cancellationToken = default
        )
        {
            return Reconfigure?.Invoke(serverUrl, token, cancellationToken) ?? Task.CompletedTask;
        }

        public Task ReconfigureAsync(
            string? serverUrl,
            string? token,
            bool allowDiscardPendingOutbox,
            CancellationToken cancellationToken = default
        )
        {
            _ = allowDiscardPendingOutbox;
            return ReconfigureAsync(serverUrl, token, cancellationToken);
        }

        public Task RefreshAsync(CancellationToken cancellationToken = default)
        {
            RefreshCount++;
            return Task.CompletedTask;
        }

        public Task SetQueryAsync(
            TaskListQuery query,
            CancellationToken cancellationToken = default
        )
        {
            LastQuery = query;
            return Task.CompletedTask;
        }

        public Task<QuickAddPreview> PreviewQuickAddAsync(
            string input,
            CancellationToken cancellationToken = default
        ) => PreviewOperation?.Invoke(input, cancellationToken) ?? Task.FromResult(Preview);

        public Task AddAsync(
            string input,
            TaskListQuery context,
            CancellationToken cancellationToken = default
        )
        {
            AddCount++;
            LastAddedInput = input;
            LastAddContext = context;
            return AddOperation?.Invoke(input, context, cancellationToken) ?? Task.CompletedTask;
        }

        public Task UpdateTaskAsync(
            TaskEditInput input,
            CancellationToken cancellationToken = default
        )
        {
            LastEdit = input;
            return Update?.Invoke(input, cancellationToken) ?? Task.CompletedTask;
        }

        public Task DeleteTaskAsync(string taskId, CancellationToken cancellationToken = default)
        {
            DeleteCount++;
            LastDeletedId = taskId;
            return Task.CompletedTask;
        }

        public Task SetStatusAsync(
            string taskId,
            string status,
            CancellationToken cancellationToken = default
        )
        {
            SetStatusCount++;
            return Task.CompletedTask;
        }

        public Task SetCompletionAsync(
            string taskId,
            bool completed,
            CancellationToken cancellationToken = default
        )
        {
            SetCompletionCount++;
            return Task.CompletedTask;
        }

        public Task CompleteTasksAsync(
            IReadOnlyList<string> taskIds,
            CancellationToken cancellationToken = default
        )
        {
            CompleteCount++;
            return Task.CompletedTask;
        }

        public Task UndoCompletionAsync(CancellationToken cancellationToken = default)
        {
            UndoCount++;
            return Task.CompletedTask;
        }

        public Task ScheduleTasksAsync(
            IReadOnlyList<string> taskIds,
            string? scheduled,
            CancellationToken cancellationToken = default
        )
        {
            ScheduleCount++;
            return Task.CompletedTask;
        }

        public Task PrioritizeTasksAsync(
            IReadOnlyList<string> taskIds,
            string priority,
            CancellationToken cancellationToken = default
        )
        {
            PrioritizeCount++;
            return Task.CompletedTask;
        }

        public Task DeleteTasksAsync(
            IReadOnlyList<string> taskIds,
            CancellationToken cancellationToken = default
        )
        {
            DeleteManyCount++;
            return Task.CompletedTask;
        }

        public Task<SavedViewDefinition> CreateSavedViewAsync(
            string name,
            string symbol,
            string tint,
            bool favorite,
            TaskListQuery query,
            CancellationToken cancellationToken = default
        ) => throw new NotSupportedException();

        public Task UpdateSavedViewAsync(
            SavedViewDefinition view,
            CancellationToken cancellationToken = default
        ) => Task.CompletedTask;

        public Task<SavedViewDefinition> DuplicateSavedViewAsync(
            string viewId,
            CancellationToken cancellationToken = default
        ) => throw new NotSupportedException();

        public Task DeleteSavedViewAsync(
            string viewId,
            CancellationToken cancellationToken = default
        ) => Task.CompletedTask;

        public Task MoveSavedViewAsync(
            string viewId,
            int index,
            CancellationToken cancellationToken = default
        ) => Task.CompletedTask;

        public Task RestoreDefaultSavedViewsAsync(CancellationToken cancellationToken = default) =>
            Task.CompletedTask;

        public Task RetryParkedMutationAsync(
            string mutationId,
            CancellationToken cancellationToken = default
        ) => RecordParkedAsync();

        public Task DiscardParkedMutationAsync(
            string mutationId,
            CancellationToken cancellationToken = default
        ) => RecordParkedAsync();

        internal int DisconnectCount { get; private set; }
        internal int EntityMutationCount { get; private set; }
        internal int SubtaskCount { get; private set; }
        internal int CommentCount { get; private set; }
        internal Func<bool, CancellationToken, Task>? DisconnectHandler { get; set; }
        internal Func<
            string,
            string,
            CancellationToken,
            Task<byte[]>
        >? DownloadHandler { get; set; }

        public Task<string> CreateProjectAsync(
            string name,
            string? color = null,
            bool isFavorite = false,
            string? parentId = null,
            CancellationToken cancellationToken = default
        )
        {
            EntityMutationCount++;
            return Task.FromResult("proj-test");
        }

        public Task UpdateProjectAsync(
            string projectId,
            string? name = null,
            string? color = null,
            bool? isFavorite = null,
            string? parentId = null,
            bool? isArchived = null,
            CancellationToken cancellationToken = default
        )
        {
            EntityMutationCount++;
            return Task.CompletedTask;
        }

        public Task DeleteProjectAsync(
            string projectId,
            CancellationToken cancellationToken = default
        )
        {
            EntityMutationCount++;
            return Task.CompletedTask;
        }

        public Task<string> CreateSectionAsync(
            string projectId,
            string name,
            double? sectionOrder = null,
            CancellationToken cancellationToken = default
        )
        {
            EntityMutationCount++;
            return Task.FromResult("sec-test");
        }

        public Task UpdateSectionAsync(
            string sectionId,
            string? name = null,
            double? sectionOrder = null,
            bool? isArchived = null,
            CancellationToken cancellationToken = default
        )
        {
            EntityMutationCount++;
            return Task.CompletedTask;
        }

        public Task DeleteSectionAsync(
            string sectionId,
            CancellationToken cancellationToken = default
        )
        {
            EntityMutationCount++;
            return Task.CompletedTask;
        }

        public Task<string> CreateLabelAsync(
            string name,
            string? color = null,
            bool isFavorite = false,
            CancellationToken cancellationToken = default
        )
        {
            EntityMutationCount++;
            return Task.FromResult("lbl-test");
        }

        public Task UpdateLabelAsync(
            string labelId,
            string? name = null,
            string? color = null,
            bool? isFavorite = null,
            CancellationToken cancellationToken = default
        )
        {
            EntityMutationCount++;
            return Task.CompletedTask;
        }

        public Task DeleteLabelAsync(string labelId, CancellationToken cancellationToken = default)
        {
            EntityMutationCount++;
            return Task.CompletedTask;
        }

        public Task MoveTasksAsync(
            IReadOnlyList<string> taskIds,
            string targetProjectId,
            string? targetSectionId = null,
            string? targetParentId = null,
            double? childOrder = null,
            CancellationToken cancellationToken = default
        )
        {
            EntityMutationCount++;
            return Task.CompletedTask;
        }

        public Task<string> AddSubtaskAsync(
            string parentTaskId,
            string title,
            CancellationToken cancellationToken = default
        )
        {
            SubtaskCount++;
            return Task.FromResult("sub-test");
        }

        public Task<FacetCommentItem> AddCommentAsync(
            string taskId,
            string body,
            string? fileName = null,
            byte[]? attachmentBytes = null,
            CancellationToken cancellationToken = default
        )
        {
            CommentCount++;
            return Task.FromResult(
                new FacetCommentItem("cmt-test", body, "2026-10-08T00:00:00Z", fileName)
            );
        }

        public Task DeleteCommentAsync(
            string taskId,
            string commentId,
            CancellationToken cancellationToken = default
        )
        {
            CommentCount++;
            return Task.CompletedTask;
        }

        public Task<byte[]> DownloadAttachmentAsync(
            string taskId,
            string commentId,
            CancellationToken cancellationToken = default
        ) =>
            DownloadHandler?.Invoke(taskId, commentId, cancellationToken)
            ?? Task.FromResult(new byte[] { 1, 2, 3 });

        public Task DisconnectAsync(
            bool allowDiscardPendingOutbox = false,
            CancellationToken cancellationToken = default
        )
        {
            DisconnectCount++;
            return DisconnectHandler?.Invoke(allowDiscardPendingOutbox, cancellationToken)
                ?? Task.CompletedTask;
        }

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;

        private Task RecordParkedAsync()
        {
            ParkedCount++;
            return Task.CompletedTask;
        }
    }
}
