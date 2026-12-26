using System.Runtime.ExceptionServices;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.Windows.AppLifecycle;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using Windows.ApplicationModel.Activation;

namespace TaskNotes.Windows.App
{
    /// <summary>Provides dependency composition, diagnostics, and packaged or unpackaged activation.</summary>
    public partial class App : Application
    {
        private readonly IHost _host;
        private readonly ILogger<App> _logger;
        private readonly UiOperationQueue _uiOperations;
        private readonly FirstPartyErrorsClient _errorsClient;
        private readonly OfflineErrorsSpool _errorsQueue;
        private MainWindow? _window;
        private FacetWriterLease? _writerLease;
        private bool _closing;
        private bool _writerClosed;
        private bool _resourcesInstalled;
        private readonly string _storeDirectory;
#if TASKNOTES_E2E
        private readonly Acceptance.StandaloneAcceptanceBootstrap? _acceptance;
#endif

        /// <summary>Initializes application resources and the dependency composition root.</summary>
        public App()
        {
            InitializeComponent();
            string localFolder = PackageIdentity.LocalDataRoot;
#if TASKNOTES_E2E
            if (Program.AcceptanceDescriptorPath is { } descriptor)
            {
                if (
                    !PackageIdentity.IsPackaged
                    || global::Windows.ApplicationModel.Package.Current.Id.Name
                        != "red.sjer.TaskNotes.E2E"
                )
                    throw new InvalidDataException(
                        "Standalone acceptance requires the isolated package identity."
                    );
                _acceptance = new Acceptance.StandaloneAcceptanceBootstrap(
                    descriptor,
                    localFolder,
                    global::Windows.ApplicationModel.Package.Current.Id.FamilyName,
                    File.ReadAllText(
                        Path.Combine(AppContext.BaseDirectory, "Acceptance", "contract.json")
                    )
                );
            }
            _storeDirectory = _acceptance?.Descriptor.EngineDirectory
                ?? (PackageIdentity.IsPackaged ? Path.Combine(localFolder, "Facet") : localFolder);
#else
            _storeDirectory = PackageIdentity.IsPackaged
                ? Path.Combine(localFolder, "Facet")
                : localFolder;
#endif
            JsonLineLoggerProvider diagnostics = new(Path.Combine(localFolder, "Logs"));
            _errorsQueue = new OfflineErrorsSpool(Path.Combine(localFolder, "ErrorsQueue"));
            _errorsClient = FirstPartyErrorsClient.CreateDefault(
                release: typeof(App).Assembly.GetName().Version?.ToString()
            );
            _ = _errorsClient.FlushQueueAsync(_errorsQueue);
            _host = new HostBuilder()
                .UseDefaultServiceProvider(
                    (_, options) =>
                    {
                        options.ValidateOnBuild = true;
                        options.ValidateScopes = true;
                    }
                )
                .ConfigureLogging(logging =>
                {
                    logging.ClearProviders();
                    logging.SetMinimumLevel(LogLevel.Debug);
                    logging.AddProvider(diagnostics);
                })
                .ConfigureServices(services =>
                {
                    services.AddSingleton(_ =>
#if TASKNOTES_E2E
                        _acceptance is not null
                            ? new AppSettingsService(_acceptance.Descriptor.RunId)
                            :
#endif
                            new AppSettingsService()
                    );
                    services.AddSingleton<IFacetSecretStore>(provider =>
                        provider.GetRequiredService<AppSettingsService>()
                    );
                    services.AddSingleton<IServerConfigurationStore>(provider =>
                        provider.GetRequiredService<AppSettingsService>()
                    );
                    services.AddSingleton<IShellPreferencesStore>(provider =>
                        provider.GetRequiredService<AppSettingsService>()
                    );
                    services.AddSingleton<IUiDispatcher>(_ => new WinUiDispatcher(
                        DispatcherQueue.GetForCurrentThread()
                            ?? throw new InvalidOperationException(
                                "Facet must be composed on the WinUI thread."
                            )
                    ));
                    services.AddSingleton(provider => new UiOperationQueue(
                        DispatcherQueue.GetForCurrentThread()
                            ?? throw new InvalidOperationException(
                                "Facet must be composed on the WinUI thread."
                            ),
                        provider.GetRequiredService<ILogger<UiOperationQueue>>()
                    ));
                    services.AddSingleton<INetworkConnectivityMonitor>(
                        _ => new WinRtNetworkConnectivityMonitor()
                    );
                    services.AddSingleton(provider => new FacetSyncStore(
                        _storeDirectory,
#if TASKNOTES_E2E
                        autoSyncOnMutate: _acceptance is null,
#else
                        autoSyncOnMutate: true,
#endif
                        networkMonitor: provider.GetRequiredService<INetworkConnectivityMonitor>()
                    ));
                    services.AddSingleton<ITaskNotesStore>(provider =>
                        provider.GetRequiredService<FacetSyncStore>()
                    );
                    services.AddSingleton<ShellViewModel>();
                    services.AddSingleton<TaskEditorViewModel>();
                    services.AddSingleton<QuickAddViewModel>();
                    services.AddSingleton<SettingsViewModel>();
                    services.AddSingleton<GlobalHotkeyViewModel>();
                    services.AddSingleton(provider => new MainWindow(
                        provider.GetRequiredService<FacetSyncStore>(),
                        provider.GetRequiredService<ShellViewModel>(),
                        provider.GetRequiredService<AppSettingsService>(),
                        provider.GetRequiredService<ILogger<MainWindow>>(),
                        provider.GetRequiredService<UiOperationQueue>(),
                        provider.GetRequiredService<QuickAddViewModel>(),
                        provider.GetRequiredService<TaskEditorViewModel>(),
                        provider.GetRequiredService<SettingsViewModel>(),
                        provider.GetRequiredService<GlobalHotkeyViewModel>()
                    ));
                })
                .Build();
            _logger = _host.Services.GetRequiredService<ILogger<App>>();
            _uiOperations = _host.Services.GetRequiredService<UiOperationQueue>();
            UnhandledException += OnUnhandledException;
            AppDomain.CurrentDomain.UnhandledException += OnDomainUnhandledException;
            TaskScheduler.UnobservedTaskException += OnUnobservedTaskException;
        }

        /// <summary>Creates the main window or redirects activation to the existing process.</summary>
        protected override void OnLaunched(Microsoft.UI.Xaml.LaunchActivatedEventArgs args)
        {
            if (!_resourcesInstalled)
            {
                PresentationResources.Install(Resources);
                _resourcesInstalled = true;
            }
            _uiOperations.Run("launch", () => LaunchAsync(args));
        }

        private async Task LaunchAsync(Microsoft.UI.Xaml.LaunchActivatedEventArgs args)
        {
            _ = args;
            AppActivationArguments? activation = null;
            if (PackageIdentity.IsPackaged)
            {
                activation = AppInstance.GetCurrent().GetActivatedEventArgs();
                AppInstance instance = AppInstance.FindOrRegisterForKey("TaskNotes.Main");
                if (!instance.IsCurrent)
                {
                    await instance.RedirectActivationToAsync(activation);
                    Exit();
                    return;
                }
                instance.Activated += InstanceActivated;
            }

#if TASKNOTES_E2E
            _acceptance?.Prepare();
#endif
#if TASKNOTES_E2E
            if (_acceptance is null)
#endif
                FacetBackgroundRegistration.Stop();

            using CancellationTokenSource takeover = new(TimeSpan.FromSeconds(60));
            _writerLease = await FacetWriterLease.AcquireAsync(_storeDirectory, takeover.Token);
            await _host.StartAsync();
            _window = _host.Services.GetRequiredService<MainWindow>();
#if TASKNOTES_E2E
            if (_acceptance is not null)
                _window.ConfigureStandaloneAcceptance(_acceptance.Descriptor.RunId);
#endif
            _window.AppWindow.Closing += (_, closing) =>
            {
                if (_writerClosed)
                    return;
                closing.Cancel = true;
                if (_closing)
                    return;
                _closing = true;
                _uiOperations.Run("release-sync-writer", async () =>
                {
                    if (!await _window.ConfirmCloseAsync())
                    {
                        _closing = false;
                        return;
                    }
                    _window.DisableInteractions();
                    await CloseWriterAsync();
#if TASKNOTES_E2E
                    if (_acceptance is null)
#endif
                        await FacetBackgroundRegistration.EnableAsync(
                            _host.Services.GetRequiredService<AppSettingsService>()
                        );
                    _writerClosed = true;
                    _window.Close();
                });
            };
            _window.Activate();
            if (activation is not null)
                await RouteActivationAsync(activation);
        }

        private async Task CloseWriterAsync()
        {
            ExceptionDispatchInfo? failure = null;
            try
            {
                if (_window is not null)
                    await _window.DisposeAsync();
            }
            catch (Exception error)
            {
                failure = ExceptionDispatchInfo.Capture(error);
            }
            try
            {
                await _host.Services.GetRequiredService<FacetSyncStore>().DisposeAsync();
            }
            catch (Exception error)
            {
                failure ??= ExceptionDispatchInfo.Capture(error);
            }
            finally
            {
                if (_writerLease is not null)
                    try
                    {
                        await _writerLease.DisposeAsync();
                    }
                    catch (Exception error)
                    {
                        failure ??= ExceptionDispatchInfo.Capture(error);
                    }
                _writerLease = null;
            }
            failure?.Throw();
        }

        private void InstanceActivated(object? sender, AppActivationArguments args)
        {
            _ = sender;
            if (_window is not null)
            {
                _uiOperations.Run("redirected-activation", () =>
                    EnqueueAsync(_window.DispatcherQueue, () => RouteActivationAsync(args))
                );
            }
        }

        private async Task RouteActivationAsync(AppActivationArguments args)
        {
            if (
                _window is not null
                && args.Kind == ExtendedActivationKind.Protocol
                && args.Data is IProtocolActivatedEventArgs protocol
            )
            {
                await _window.ActivateRouteAsync(protocol.Uri);
            }
        }

        private static async Task EnqueueAsync(DispatcherQueue dispatcher, Func<Task> operation)
        {
            ArgumentNullException.ThrowIfNull(dispatcher);
            ArgumentNullException.ThrowIfNull(operation);
            TaskCompletionSource<Task> scheduled = new(
                TaskCreationOptions.RunContinuationsAsynchronously
            );
            if (!dispatcher.TryEnqueue(() => scheduled.SetResult(operation())))
            {
                throw new InvalidOperationException(
                    "The Facet UI dispatcher rejected activation work."
                );
            }
            Task operationTask = await scheduled.Task.ConfigureAwait(false);
            await operationTask.ConfigureAwait(false);
        }

        private void OnUnhandledException(
            object sender,
            Microsoft.UI.Xaml.UnhandledExceptionEventArgs args
        )
        {
            _ = sender;
            _errorsClient.EnqueueCrash("ui.unhandled_exception", args.Exception, _errorsQueue);
            LogUnhandledUiException(_logger, args.Exception);
        }

        private void OnDomainUnhandledException(
            object? sender,
            System.UnhandledExceptionEventArgs args
        )
        {
            _ = sender;
            Exception? exception = args.ExceptionObject is Exception error ? error : null;
            _errorsClient.EnqueueCrash("process.unhandled_exception", exception, _errorsQueue);
            LogUnhandledProcessException(_logger, exception);
        }

        private void OnUnobservedTaskException(
            object? sender,
            UnobservedTaskExceptionEventArgs args
        )
        {
            _ = sender;
            _ = _errorsClient.ReportOrQueueAsync(
                "task.unobserved_exception",
                args.Exception.GetType().Name,
                _errorsQueue
            );
            LogUnobservedTaskException(_logger, args.Exception);
        }

        [LoggerMessage(
            EventId = 1001,
            Level = LogLevel.Critical,
            Message = "Facet encountered an unhandled UI exception."
        )]
        private static partial void LogUnhandledUiException(ILogger logger, Exception exception);

        [LoggerMessage(
            EventId = 1002,
            Level = LogLevel.Critical,
            Message = "Facet encountered an unhandled process exception."
        )]
        private static partial void LogUnhandledProcessException(
            ILogger logger,
            Exception? exception
        );

        [LoggerMessage(
            EventId = 1003,
            Level = LogLevel.Critical,
            Message = "Facet detected an unobserved task exception."
        )]
        private static partial void LogUnobservedTaskException(ILogger logger, Exception exception);
    }
}
