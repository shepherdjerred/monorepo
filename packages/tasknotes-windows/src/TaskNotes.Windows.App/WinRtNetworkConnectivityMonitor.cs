using TaskNotes.Windows.Host;
using Windows.Networking.Connectivity;

namespace TaskNotes.Windows.App
{
    /// <summary>Bridges WinRT <see cref="NetworkInformation.NetworkStatusChanged"/> to the portable sync store.</summary>
    internal sealed class WinRtNetworkConnectivityMonitor : INetworkConnectivityMonitor
    {
        private bool _wasConnected;
        private int _disposed;

        /// <summary>Initializes the WinRT network connectivity monitor.</summary>
        internal WinRtNetworkConnectivityMonitor()
        {
            _wasConnected = QueryIsConnected();
            NetworkInformation.NetworkStatusChanged += OnNetworkStatusChanged;
        }

        /// <inheritdoc />
        public event EventHandler? ConnectivityRestored;

        /// <inheritdoc />
        public bool IsConnected => QueryIsConnected();

        /// <inheritdoc />
        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) == 1)
            {
                return;
            }
            NetworkInformation.NetworkStatusChanged -= OnNetworkStatusChanged;
        }

        private void OnNetworkStatusChanged(object? sender)
        {
            _ = sender;
            if (Volatile.Read(ref _disposed) == 1)
            {
                return;
            }
            bool nowConnected = QueryIsConnected();
            bool previouslyConnected = _wasConnected;
            _wasConnected = nowConnected;
            if (nowConnected && !previouslyConnected)
            {
                ConnectivityRestored?.Invoke(this, EventArgs.Empty);
            }
        }

        private static bool QueryIsConnected()
        {
            ConnectionProfile? profile = NetworkInformation.GetInternetConnectionProfile();
            if (profile is null)
            {
                return false;
            }
            NetworkConnectivityLevel level = profile.GetNetworkConnectivityLevel();
            return level
                is NetworkConnectivityLevel.InternetAccess
                    or NetworkConnectivityLevel.LocalAccess;
        }
    }
}
