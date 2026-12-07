namespace TaskNotes.Windows.Host;

/// <summary>Notifies sync stores when host network connectivity transitions back online.</summary>
public interface INetworkConnectivityMonitor : IDisposable
{
    /// <summary>Occurs when usable network connectivity is restored.</summary>
    event EventHandler? ConnectivityRestored;

    /// <summary>Gets whether the host currently reports usable network connectivity.</summary>
    bool IsConnected { get; }
}
