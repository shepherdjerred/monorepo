using CommunityToolkit.Mvvm.ComponentModel;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.Presentation
{
    /// <summary>Portable server configuration and parked-change presentation.</summary>
    public sealed class SettingsViewModel : ObservableObject, IDisposable
    {
        /// <summary>Default Tailscale server URL offered when no endpoint has been saved yet.</summary>
        public const string DefaultServerUrl = "https://tasknotes.tailnet-1a49.ts.net";

        private readonly ITaskNotesStore _store;
        private readonly IServerConfigurationStore _configuration;
        private readonly IUiDispatcher _dispatcher;
        private string _serverUrl = DefaultServerUrl;
        private string _token = string.Empty;
        private string? _validationError;
        private bool _requiresDiscardConfirmation;
        private TaskNotesState _state;
        private bool _disposed;

        /// <summary>Initializes settings over platform-secure configuration storage.</summary>
        public SettingsViewModel(
            ITaskNotesStore store,
            IServerConfigurationStore configuration,
            IUiDispatcher dispatcher
        )
        {
            _store = store ?? throw new ArgumentNullException(nameof(store));
            _configuration = configuration
                ?? throw new ArgumentNullException(nameof(configuration));
            _dispatcher = dispatcher ?? throw new ArgumentNullException(nameof(dispatcher));
            _state = store.State;
            _store.StateChanged += StoreStateChanged;
        }

        /// <summary>Gets or sets the server URL.</summary>
        public string ServerUrl
        {
            get => _serverUrl;
            set => SetProperty(ref _serverUrl, value);
        }

        /// <summary>Gets or sets the in-memory token.</summary>
        public string Token
        {
            get => _token;
            set => SetProperty(ref _token, value);
        }

        /// <summary>Gets the validation or connection error.</summary>
        public string? ValidationError
        {
            get => _validationError;
            private set
            {
                if (SetProperty(ref _validationError, value))
                {
                    OnPropertyChanged(nameof(StatusMessage));
                }
            }
        }

        /// <summary>Gets whether switching servers requires explicit confirmation to discard unsynced local changes.</summary>
        public bool RequiresDiscardConfirmation
        {
            get => _requiresDiscardConfirmation;
            private set => SetProperty(ref _requiresDiscardConfirmation, value);
        }

        /// <summary>Gets the number of pending unsynced local mutations in the outbox.</summary>
        public int PendingMutationCount => checked((int)State.PendingCount);

        /// <summary>Gets whether unsynced local mutations exist in the outbox.</summary>
        public bool HasUnsyncedMutations => State.PendingCount > 0;

        /// <summary>Gets the current store state.</summary>
        public TaskNotesState State
        {
            get => _state;
            private set
            {
                if (SetProperty(ref _state, value))
                {
                    if (!HasUnsyncedMutations)
                    {
                        RequiresDiscardConfirmation = false;
                    }
                    OnPropertyChanged(nameof(PendingMutationCount));
                    OnPropertyChanged(nameof(HasUnsyncedMutations));
                    OnPropertyChanged(nameof(ParkedChanges));
                    OnPropertyChanged(nameof(StatusMessage));
                }
            }
        }

        /// <summary>Gets parked changes requiring user action.</summary>
        public IReadOnlyList<ParkedChange> ParkedChanges => State.ParkedChanges;

        /// <summary>Gets the current connection or validation status shown on the Settings page.</summary>
        public string StatusMessage =>
            ValidationError
            ?? State.UserFacingError
            ?? (
                State.SyncState == TaskNotesSyncState.Connected
                    ? "Connected to Facet sync server."
                    : State.SyncState.ToString()
            );

        /// <summary>Loads the URL and credential into editable memory.</summary>
        public void Load()
        {
            ServerConfiguration current = _configuration.Load();
            ServerUrl = string.IsNullOrWhiteSpace(current.ServerUrl)
                ? DefaultServerUrl
                : current.ServerUrl;
            Token = current.Token ?? string.Empty;
            RequiresDiscardConfirmation = false;
            ValidationError = null;
        }

        /// <summary>Validates, connects, and persists configuration only after success.</summary>
        public Task<bool> SaveAndSyncAsync(CancellationToken cancellationToken = default) =>
            SaveAndSyncAsync(allowDiscardPendingOutbox: false, cancellationToken);

        /// <summary>Validates, connects, and persists configuration, guarding unsynced local mutations when changing servers.</summary>
        public async Task<bool> SaveAndSyncAsync(
            bool allowDiscardPendingOutbox,
            CancellationToken cancellationToken = default
        )
        {
            string serverUrl = ServerUrl.Trim();
            if (
                !Uri.TryCreate(serverUrl, UriKind.Absolute, out Uri? uri)
                || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)
            )
            {
                RequiresDiscardConfirmation = false;
                ValidationError = "Enter an absolute HTTP or HTTPS TaskNotes server URL.";
                return false;
            }
            ServerConfiguration previous = _configuration.Load();
            bool originChanged =
                !string.IsNullOrWhiteSpace(previous.ServerUrl)
                && !string.Equals(
                    previous.ServerUrl.Trim().TrimEnd('/'),
                    serverUrl.TrimEnd('/'),
                    StringComparison.OrdinalIgnoreCase
                );
            if (originChanged && HasUnsyncedMutations && !allowDiscardPendingOutbox)
            {
                RequiresDiscardConfirmation = true;
                ValidationError =
                    $"You have {PendingMutationCount} unsynced local {(PendingMutationCount == 1 ? "change" : "changes")}. Confirm switching servers to discard pending changes.";
                return false;
            }
            RequiresDiscardConfirmation = false;
            try
            {
                await _store.ReconfigureAsync(
                    serverUrl,
                    Token,
                    allowDiscardPendingOutbox,
                    cancellationToken
                );
            }
            catch (FacetValidationException error)
            {
                RequiresDiscardConfirmation = HasUnsyncedMutations;
                ValidationError = error.Message;
                return false;
            }
            if (_store.State.SyncState != TaskNotesSyncState.Connected)
            {
                ValidationError = _store.State.UserFacingError
                    ?? "TaskNotes could not connect to this server.";
                if (previous.ServerUrl is string restoredUrl)
                {
                    await _store.ReconfigureAsync(restoredUrl, previous.Token, cancellationToken);
                }
                return false;
            }
            _configuration.Save(serverUrl, Token);
            ValidationError = null;
            return true;
        }

        /// <summary>Retries one parked mutation.</summary>
        public Task RetryParkedAsync(
            string mutationId,
            CancellationToken cancellationToken = default
        )
        {
            return _store.RetryParkedMutationAsync(mutationId, cancellationToken);
        }

        /// <summary>Discards one parked mutation.</summary>
        public Task DiscardParkedAsync(
            string mutationId,
            CancellationToken cancellationToken = default
        )
        {
            return _store.DiscardParkedMutationAsync(mutationId, cancellationToken);
        }

        /// <summary>Stops observing store state.</summary>
        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            _store.StateChanged -= StoreStateChanged;
        }

        private void StoreStateChanged(object? sender, EventArgs eventArgs)
        {
            _ = sender;
            _ = eventArgs;
            if (_dispatcher.HasThreadAccess)
            {
                State = _store.State;
            }
            else
            {
                _dispatcher.Enqueue(() => State = _store.State);
            }
        }
    }
}
