using TaskNotes.Windows.Presentation;
using Windows.Media.Core;
using Windows.Media.Playback;

namespace TaskNotes.Windows.App;

/// <summary>Short bundled effects loaded off the UI thread with polyphonic voice pooling and no transport controls.</summary>
internal sealed class NativeTaskFeedback : IDisposable
{
    private static readonly string[] Cues = ["create", "complete", "delete", "reverse"];

    private readonly Dictionary<string, VoicePool> _pools = new(StringComparer.Ordinal);
    private readonly CancellationTokenSource _disposeCts = new();
    private readonly object _gate = new();
    private bool _disposed;

    internal NativeTaskFeedback(FeedbackPolicy policy, Action<string> failed)
    {
        ArgumentNullException.ThrowIfNull(policy);
        ArgumentNullException.ThrowIfNull(failed);
        CancellationToken token = _disposeCts.Token;
        _ = Task.Run(() => Prepare(policy, failed, token), token);
    }

    internal void TryPlay(string cue, Func<bool> claim)
    {
        lock (_gate)
        {
            if (_disposed || !_pools.TryGetValue(cue, out VoicePool? pool))
                return;
            MediaPlayer? voice = pool.SelectReadyVoice();
            // Unready effects are consumed without scheduling a late playback.
            if (voice is null || !claim())
                return;
            voice.PlaybackSession.Position = TimeSpan.Zero;
            voice.Play();
        }
    }

    public void Dispose()
    {
        VoicePool[] pools;
        lock (_gate)
        {
            if (_disposed)
                return;
            _disposed = true;
            pools = [.. _pools.Values];
            _pools.Clear();
        }
        _disposeCts.Cancel();
        _disposeCts.Dispose();
        foreach (VoicePool pool in pools)
            pool.Dispose();
    }

    internal void Stop()
    {
        lock (_gate)
        {
            foreach (VoicePool pool in _pools.Values)
                pool.PauseAll();
        }
    }

    private void Prepare(
        FeedbackPolicy policy,
        Action<string> failed,
        CancellationToken cancellationToken
    )
    {
        try
        {
            foreach (string cue in Cues)
            {
                if (cancellationToken.IsCancellationRequested)
                    return;
                string path = Path.Combine(
                    AppContext.BaseDirectory,
                    "Assets",
                    "Feedback",
                    cue + ".wav"
                );
                policy.ValidateAsset(cue, File.ReadAllBytes(path));
                if (cancellationToken.IsCancellationRequested)
                    return;

                Uri uri = new(path, UriKind.Absolute);
                VoicePool pool = new(FeedbackPolicy.MaxConcurrentVoices);
                for (int index = 0; index < pool.Voices.Length; index++)
                {
                    int voiceIndex = index;
                    MediaPlayer player = new()
                    {
                        AutoPlay = false,
                        AudioCategory = MediaPlayerAudioCategory.SoundEffects,
                    };
                    player.CommandManager.IsEnabled = false;
                    player.MediaOpened += (_, _) =>
                    {
                        lock (_gate)
                            pool.Ready[voiceIndex] = true;
                    };
                    player.MediaFailed += (_, _) =>
                    {
                        lock (_gate)
                            pool.Ready[voiceIndex] = false;
                        failed(
                            "Windows could not load a task feedback sound. Check sound output or disable task sounds in Settings."
                        );
                    };
                    pool.Voices[voiceIndex] = player;
                    player.Source = MediaSource.CreateFromUri(uri);
                }

                bool disposePool = false;
                lock (_gate)
                {
                    if (_disposed)
                        disposePool = true;
                    else
                        _pools[cue] = pool;
                }
                if (disposePool)
                    pool.Dispose();
            }
        }
        catch (Exception error)
            when (error
                    is IOException
                        or UnauthorizedAccessException
                        or InvalidDataException
                        or System.Runtime.InteropServices.COMException
            )
        {
            if (!cancellationToken.IsCancellationRequested)
            {
                failed(
                    "Windows could not load a task feedback sound. Check sound output or disable task sounds in Settings."
                );
            }
        }
    }

    private sealed class VoicePool(int size) : IDisposable
    {
        internal MediaPlayer?[] Voices { get; } = new MediaPlayer?[size];

        internal bool[] Ready { get; } = new bool[size];

        private int _nextIndex;

        internal MediaPlayer? SelectReadyVoice()
        {
            for (int offset = 0; offset < Voices.Length; offset++)
            {
                int index = (_nextIndex + offset) % Voices.Length;
                if (
                    Ready[index]
                    && Voices[index] is MediaPlayer voice
                    && voice.PlaybackSession.PlaybackState != MediaPlaybackState.Playing
                )
                {
                    _nextIndex = (index + 1) % Voices.Length;
                    return voice;
                }
            }
            for (int offset = 0; offset < Voices.Length; offset++)
            {
                int index = (_nextIndex + offset) % Voices.Length;
                if (Ready[index] && Voices[index] is MediaPlayer voice)
                {
                    _nextIndex = (index + 1) % Voices.Length;
                    return voice;
                }
            }
            return null;
        }

        internal void PauseAll()
        {
            foreach (MediaPlayer? voice in Voices)
                voice?.Pause();
        }

        public void Dispose()
        {
            for (int index = 0; index < Voices.Length; index++)
            {
                Voices[index]?.Dispose();
                Voices[index] = null;
                Ready[index] = false;
            }
        }
    }
}
