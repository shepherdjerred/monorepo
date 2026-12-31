// Generated TypeScript types for seaweedfs Helm chart

export type SeaweedfsHelmValuesGlobal = {
  /**
   * global.imageRegistry and global.imagePullSecrets are standard Helm conventions
   * shared across subcharts. See https://helm.sh/docs/chart_template_guide/subcharts_and_globals/
   *
   * @default ""
   */
  imageRegistry?: string;
  /**
   * @default ""
   */
  imagePullSecrets?: string;
  /**
   * All app-specific global values are namespaced under global.seaweedfs
   * to avoid polluting the shared global namespace when used as a subchart.
   *
   * @default {...} (19 keys)
   */
  seaweedfs?: SeaweedfsHelmValuesGlobalSeaweedfs;
};

export type SeaweedfsHelmValuesGlobalSeaweedfs = {
  /**
   * @default true
   */
  createClusterRole?: boolean;
  /**
   * @default {"repository":"","name":"chrislusf/seaweedfs"}
   */
  image?: SeaweedfsHelmValuesGlobalSeaweedfsImage;
  /**
   * Enterprise license file, held in a Secret in the release namespace and
   * mounted read-only on the components that run a master. A renewed Secret
   * reaches the running master without a restart. SEAWEED_LICENSE is reserved
   * while this is set: an extraEnvironmentVars entry of that name is dropped.
   *
   * @default {"existingSecret":"","secretKey":"seaweed-license.json","mountPath":"/etc/seaweedfs/license"}
   */
  license?: SeaweedfsHelmValuesGlobalSeaweedfsLicense;
  /**
   * @default "IfNotPresent"
   */
  imagePullPolicy?: string;
  /**
   * @default "Always"
   */
  restartPolicy?: string;
  /**
   * @default 1
   */
  loggingLevel?: number;
  /**
   * Writable temporary storage used when containers run with a read-only root filesystem.
   *
   * @default {"sizeLimit":""}
   */
  tmpDir?: SeaweedfsHelmValuesGlobalSeaweedfsTmpDir;
  /**
   * @default false
   */
  enableSecurity?: boolean;
  masterServer?: unknown;
  /**
   * enableSecurity (mTLS); required for the Admin UI Users tab.
   *
   * @default {"jwtSigning":{"volumeWrite":true,"volumeRead":false,"filerWrite":false,"filerRead":false,"expiresAfterSeconds":{"volumeWrite":0,"volumeRead":0,"filerWrite":0,"filerRead":0}}}
   */
  securityConfig?: SeaweedfsHelmValuesGlobalSeaweedfsSecurityConfig;
  /**
   * Serve the volume servers' HTTP port over TLS with the chart's volume
   * certificate, and make every chart component reach them over HTTPS
   * ([https.volume] and [https.client] in security.toml). Requires
   * enableSecurity and is not supported with allInOne. Clients outside the
   * chart (weed mount, the CSI driver) need their own [https.client].
   * The volume servers do not ask for client certificates, because kubelet
   * probes cannot present one; JWT signing keeps authorizing volume access.
   * [https.client] also sends the admin UI's HTTP lookups on masters and
   * S3 over HTTPS, which their plain listeners refuse, so the UI can miss
   * volume public URLs and refuse SSE-S3 vector buckets.
   *
   * @default {"enabled":false}
   */
  volumeHttps?: SeaweedfsHelmValuesGlobalSeaweedfsVolumeHttps;
  /**
   * we will use this serviceAccountName for all ClusterRoles/ClusterRoleBindings
   *
   * @default "seaweedfs"
   */
  serviceAccountName?: string;
  /**
   * @default {}
   */
  serviceAccountAnnotations?: SeaweedfsHelmValuesGlobalSeaweedfsServiceAccountAnnotations;
  /**
   * @default true
   */
  automountServiceAccountToken?: boolean;
  /**
   * @default {"duration":"87600h","renewBefore":"720h","alphacrds":false}
   */
  certificates?: SeaweedfsHelmValuesGlobalSeaweedfsCertificates;
  /**
   * @default {...} (4 keys)
   */
  monitoring?: SeaweedfsHelmValuesGlobalSeaweedfsMonitoring;
  /**
   * if enabled will use global.seaweedfs.replicationPlacement and override master.defaultReplication & filer.defaultReplicaPlacement config
   *
   * @default false
   */
  enableReplication?: boolean;
  /**
   * replication type is XYZ:
   * X number of replica in other data centers
   * Y number of replica in other racks in the same data center
   * Z number of replica in other servers in the same rack
   *
   * @default "001"
   */
  replicationPlacement?: number;
  /**
   * @default {"WEED_CLUSTER_DEFAULT":"sw","WEED_CLUSTER_SW_MASTER":"{{ include \"seaweedfs.cluster.masterAddress\" . }}","WEED_CLUSTER_SW_FILER":"{{ include \"seaweedfs.cluster.filerAddress\" . }}"}
   */
  extraEnvironmentVars?: SeaweedfsHelmValuesGlobalSeaweedfsExtraEnvironmentVars;
};

export type SeaweedfsHelmValuesGlobalSeaweedfsImage = {
  /**
   * if repository is set, it overrides the namespace part of image.name
   *
   * @default ""
   */
  repository?: string;
  /**
   * chrislusf/seaweedfs-enterprise for the enterprise edition
   *
   * @default "chrislusf/seaweedfs"
   */
  name?: string;
};

export type SeaweedfsHelmValuesGlobalSeaweedfsLicense = {
  /**
   * @default ""
   */
  existingSecret?: string;
  /**
   * @default "seaweed-license.json"
   */
  secretKey?: string;
  /**
   * @default "/etc/seaweedfs/license"
   */
  mountPath?: string;
};

export type SeaweedfsHelmValuesGlobalSeaweedfsTmpDir = {
  /**
   * @default ""
   */
  sizeLimit?: string;
};

export type SeaweedfsHelmValuesGlobalSeaweedfsSecurityConfig = {
  /**
   * @default {...} (5 keys)
   */
  jwtSigning?: SeaweedfsHelmValuesGlobalSeaweedfsSecurityConfigJwtSigning;
};

export type SeaweedfsHelmValuesGlobalSeaweedfsSecurityConfigJwtSigning = {
  /**
   * @default true
   */
  volumeWrite?: boolean;
  /**
   * @default false
   */
  volumeRead?: boolean;
  /**
   * @default false
   */
  filerWrite?: boolean;
  /**
   * @default false
   */
  filerRead?: boolean;
  /**
   * Positive values override SeaweedFS token lifetime defaults.
   * Zero keeps the runtime defaults: 10s for writes and 60s for reads.
   *
   * @default {...} (4 keys)
   */
  expiresAfterSeconds?: SeaweedfsHelmValuesGlobalSeaweedfsSecurityConfigJwtSigningExpiresAfterSeconds;
};

export type SeaweedfsHelmValuesGlobalSeaweedfsSecurityConfigJwtSigningExpiresAfterSeconds =
  {
    /**
     * @default 0
     */
    volumeWrite?: number;
    /**
     * @default 0
     */
    volumeRead?: number;
    /**
     * @default 0
     */
    filerWrite?: number;
    /**
     * @default 0
     */
    filerRead?: number;
  };

export type SeaweedfsHelmValuesGlobalSeaweedfsVolumeHttps = {
  /**
   * @default false
   */
  enabled?: boolean;
};

export type SeaweedfsHelmValuesGlobalSeaweedfsServiceAccountAnnotations =
  object;

export type SeaweedfsHelmValuesGlobalSeaweedfsCertificates = {
  /**
   * @default "87600h"
   */
  duration?: string;
  /**
   * @default "720h"
   */
  renewBefore?: string;
  /**
   * @default false
   */
  alphacrds?: boolean;
};

export type SeaweedfsHelmValuesGlobalSeaweedfsMonitoring = {
  /**
   * @default false
   */
  enabled?: boolean;
  gatewayHost?: unknown;
  gatewayPort?: unknown;
  /**
   * @default {}
   */
  additionalLabels?: SeaweedfsHelmValuesGlobalSeaweedfsMonitoringAdditionalLabels;
};

export type SeaweedfsHelmValuesGlobalSeaweedfsMonitoringAdditionalLabels =
  object;

export type SeaweedfsHelmValuesGlobalSeaweedfsExtraEnvironmentVars = {
  /**
   * @default "sw"
   */
  WEED_CLUSTER_DEFAULT?: string;
  /**
   * @default "{{ include "seaweedfs.cluster.masterAddress" . }}"
   */
  WEED_CLUSTER_SW_MASTER?: string;
  /**
   * @default "{{ include "seaweedfs.cluster.filerAddress" . }}"
   */
  WEED_CLUSTER_SW_FILER?: string;
};

export type SeaweedfsHelmValuesImage = {
  /**
   * @default ""
   */
  registry?: string;
  /**
   * @default ""
   */
  repository?: string;
  /**
   * @default ""
   */
  tag?: string;
};

export type SeaweedfsHelmValuesMaster = {
  /**
   * @default true
   */
  enabled?: boolean;
  imageOverride?: unknown;
  restartPolicy?: unknown;
  /**
   * @default 1
   */
  replicas?: number;
  /**
   * @default 9333
   */
  port?: number;
  /**
   * @default 19333
   */
  grpcPort?: number;
  /**
   * @default 9327
   */
  metricsPort?: number;
  /**
   * Metrics listen IP. If empty, defaults to ipBind
   *
   * @default ""
   */
  metricsIp?: string;
  /**
   * @default "0.0.0.0"
   */
  ipBind?: string;
  /**
   * @default false
   */
  volumePreallocate?: boolean;
  /**
   * @default 1000
   */
  volumeSizeLimitMB?: number;
  loggingOverrideLevel?: unknown;
  garbageThreshold?: unknown;
  /**
   * Prometheus push interval in seconds, default 15
   *
   * @default 15
   */
  metricsIntervalSec?: number;
  /**
   * replication type is XYZ:
   * X number of replica in other data centers
   * Y number of replica in other racks in the same data center
   * Z number of replica in other servers in the same rack
   *
   * @default "000"
   */
  defaultReplication?: number;
  /**
   * Disable http request, only gRpc operations are allowed
   *
   * @default false
   */
  disableHttp?: boolean;
  /**
   * Resume previous state on start master server
   *
   * @default false
   */
  resumeState?: boolean;
  /**
   * Use Hashicorp Raft
   *
   * @default false
   */
  raftHashicorp?: boolean;
  /**
   * Whether to bootstrap the Raft cluster. Only use it when use Hashicorp Raft
   *
   * @default false
   */
  raftBootstrap?: boolean;
  /**
   * election timeout of master servers
   *
   * @default "10s"
   */
  electionTimeout?: string;
  /**
   * heartbeat interval of master servers, and will be randomly multiplied by [1, 1.25)
   *
   * @default "300ms"
   */
  heartbeatInterval?: string;
  extraArgs?: unknown[];
  /**
   * @default "# Enter any extra configuration for master.toml..."
   */
  config?: string;
  /**
   * You can also use emptyDir storage:
   *
   * @default {...} (4 keys)
   */
  data?: SeaweedfsHelmValuesMasterData;
  /**
   * You can also use emptyDir storage:
   *
   * @default {...} (4 keys)
   */
  logs?: SeaweedfsHelmValuesMasterLogs;
  sidecars?: unknown[];
  /**
   * @default ""
   */
  initContainers?: string;
  /**
   * @default ""
   */
  extraVolumes?: string;
  /**
   * @default ""
   */
  extraVolumeMounts?: string;
  /**
   * Labels to be added to the master pods
   *
   * @default {}
   */
  podLabels?: SeaweedfsHelmValuesMasterPodLabels;
  /**
   * Annotations to be added to the master pods
   * The chart sets checksum/master-config on master pods; other checksum/* keys
   * can be used for custom rollouts.
   *
   * @default {}
   */
  podAnnotations?: SeaweedfsHelmValuesMasterPodAnnotations;
  /**
   * Annotations to be added to the master resources
   *
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesMasterAnnotations;
  /**
   * Set podManagementPolicy
   *
   * @default "Parallel"
   */
  podManagementPolicy?: string;
  /**
   * Resource requests, limits, etc. for the master cluster placement. This
   * should map directly to the value of the resources field for a PodSpec,
   * formatted as a multi-line string. By default no direct resource request
   * is made.
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * updatePartition is used to control a careful rolling update of SeaweedFS
   * masters.
   *
   * @default 0
   */
  updatePartition?: number;
  /**
   * Affinity Settings
   * Commenting out or setting as empty the affinity variable, will allow
   * deployment to single node services such as Minikube
   *
   * @default "podAntiAffinity:
  requiredDuringSchedulingIgno..."
   */
  affinity?: string;
  /**
   * Topology Spread Constraints Settings
   * This should map directly to the value of the topologySpreadConstraints
   * for a PodSpec. By Default no constraints are set.
   *
   * @default ""
   */
  topologySpreadConstraints?: string;
  /**
   * Toleration Settings for master pods
   * This should be a multi-line string matching the Toleration array
   * in a PodSpec.
   *
   * @default ""
   */
  tolerations?: string;
  /**
   * nodeSelector labels for master pod assignment, formatted as a muli-line string.
   * ref: https://kubernetes.io/docs/concepts/configuration/assign-pod-node/#nodeselector
   * Example:
   *
   * @default ""
   */
  nodeSelector?: string;
  /**
   * used to assign priority to master pods
   * ref: https://kubernetes.io/docs/concepts/configuration/pod-priority-preemption/
   *
   * @default ""
   */
  priorityClassName?: string;
  /**
   * used to specify a custom scheduler for master pods
   * ref: https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/
   *
   * @default ""
   */
  schedulerName?: string;
  /**
   * used to assign a service account.
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/
   *
   * @default ""
   */
  serviceAccountName?: string;
  /**
   * Configure security context for Pod
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * podSecurityContext:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  podSecurityContext?: SeaweedfsHelmValuesMasterPodSecurityContext;
  /**
   * Configure security context for Container
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * containerSecurityContext:
   * capabilities:
   * drop:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  containerSecurityContext?: SeaweedfsHelmValuesMasterContainerSecurityContext;
  /**
   * @default {...} (8 keys)
   */
  ingress?: SeaweedfsHelmValuesMasterIngress;
  /**
   * Gateway API HTTPRoute, an alternative to the ingress above.
   *
   * @default {...} (6 keys)
   */
  httpRoute?: SeaweedfsHelmValuesMasterHttpRoute;
  /**
   * @default {...} (4 keys)
   */
  extraEnvironmentVars?: SeaweedfsHelmValuesMasterExtraEnvironmentVars;
  /**
   * used to configure livenessProbe on master-server containers
   *
   * @default {...} (7 keys)
   */
  livenessProbe?: SeaweedfsHelmValuesMasterLivenessProbe;
  /**
   * used to configure readinessProbe on master-server containers
   *
   * @default {...} (7 keys)
   */
  readinessProbe?: SeaweedfsHelmValuesMasterReadinessProbe;
};

export type SeaweedfsHelmValuesMasterData = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
  /**
   * @default "hostPath"
   */
  type?: string;
  /**
   * @default "1Gi"
   */
  size?: string;
  /**
   * @default ""
   */
  storageClass?: string;
  /**
   * @default "/ssd"
   */
  hostPathPrefix?: string;
};

export type SeaweedfsHelmValuesMasterLogs = {
  /**
   * @default "hostPath"
   */
  type?: string;
  /**
   * @default ""
   */
  size?: string;
  /**
   * @default ""
   */
  storageClass?: string;
  /**
   * @default "/storage"
   */
  hostPathPrefix?: string;
};

export type SeaweedfsHelmValuesMasterPodLabels = object;

export type SeaweedfsHelmValuesMasterPodAnnotations = object;

export type SeaweedfsHelmValuesMasterAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesMasterPodSecurityContext = object;

export type SeaweedfsHelmValuesMasterContainerSecurityContext = object;

export type SeaweedfsHelmValuesMasterIngress = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default ""
   */
  className?: string;
  /**
   * @default "master.seaweedfs.local"
   */
  host?: string;
  /**
   * @default "/sw-master/?(.*)"
   */
  path?: string;
  /**
   * @default "ImplementationSpecific"
   */
  pathType?: string;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesMasterIngressLabels;
  /**
   * nginx.ingress.kubernetes.io/auth-type: "basic"
   * nginx.ingress.kubernetes.io/auth-secret: "default/ingress-basic-auth-secret"
   * nginx.ingress.kubernetes.io/auth-realm: 'Authentication Required - SW-Master'
   * nginx.ingress.kubernetes.io/service-upstream: "true"
   * nginx.ingress.kubernetes.io/rewrite-target: /$1
   * nginx.ingress.kubernetes.io/use-regex: "true"
   * nginx.ingress.kubernetes.io/enable-rewrite-log: "true"
   * nginx.ingress.kubernetes.io/ssl-redirect: "false"
   * nginx.ingress.kubernetes.io/force-ssl-redirect: "false"
   * nginx.ingress.kubernetes.io/configuration-snippet: |
   * sub_filter '<head>' '<head> <base href="/sw-master/">'; #add base url
   * sub_filter '="/' '="./';                                #make absolute paths to relative
   * sub_filter '=/' '=./';
   * sub_filter '/seaweedfsstatic' './seaweedfsstatic';
   * sub_filter_once off;
   *
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesMasterIngressAnnotations;
  tls?: unknown[];
};

export type SeaweedfsHelmValuesMasterIngressLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesMasterIngressAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesMasterHttpRoute = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesMasterHttpRouteLabels;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesMasterHttpRouteAnnotations;
  parentRefs?: unknown[];
  hostnames?: unknown[];
  rules?: unknown[];
};

export type SeaweedfsHelmValuesMasterHttpRouteLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesMasterHttpRouteAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesMasterExtraEnvironmentVars = {
  /**
   * @default "7"
   */
  WEED_MASTER_VOLUME_GROWTH_COPY_1?: number;
  /**
   * @default "6"
   */
  WEED_MASTER_VOLUME_GROWTH_COPY_2?: number;
  /**
   * @default "3"
   */
  WEED_MASTER_VOLUME_GROWTH_COPY_3?: number;
  /**
   * @default "1"
   */
  WEED_MASTER_VOLUME_GROWTH_COPY_OTHER?: number;
};

export type SeaweedfsHelmValuesMasterLivenessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/cluster/status","scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesMasterLivenessProbeHttpGet;
  /**
   * @default 20
   */
  initialDelaySeconds?: number;
  /**
   * @default 30
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 4
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesMasterLivenessProbeHttpGet = {
  /**
   * @default "/cluster/status"
   */
  path?: string;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesMasterReadinessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/cluster/status","scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesMasterReadinessProbeHttpGet;
  /**
   * @default 10
   */
  initialDelaySeconds?: number;
  /**
   * @default 45
   */
  periodSeconds?: number;
  /**
   * @default 2
   */
  successThreshold?: number;
  /**
   * @default 100
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesMasterReadinessProbeHttpGet = {
  /**
   * @default "/cluster/status"
   */
  path?: string;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesVolume = {
  /**
   * @default true
   */
  enabled?: boolean;
  imageOverride?: unknown;
  restartPolicy?: unknown;
  /**
   * Run the Rust volume server (/usr/bin/weed-volume) instead of the Go one.
   * Requires an image that ships the Rust binary (amd64/arm64). The Go-only
   * log flags (-logtostderr/-logdir/-v) and -pulseSeconds are dropped; set log
   * level via the RUST_LOG env var in extraEnvironmentVars if needed.
   *
   * @default false
   */
  rust?: boolean;
  /**
   * @default 8080
   */
  port?: number;
  /**
   * @default 18080
   */
  grpcPort?: number;
  /**
   * @default 9327
   */
  metricsPort?: number;
  /**
   * Metrics listen IP. If empty, defaults to ipBind
   *
   * @default ""
   */
  metricsIp?: string;
  /**
   * @default "0.0.0.0"
   */
  ipBind?: string;
  /**
   * @default 1
   */
  replicas?: number;
  loggingOverrideLevel?: unknown;
  pulseSeconds?: unknown;
  index?: unknown;
  fileSizeLimitMB?: unknown;
  /**
   * minimum free disk space(in percents). If free disk space lower this value - all volumes marks as ReadOnly
   *
   * @default 1
   */
  minFreeSpacePercent?: number;
  extraArgs?: unknown[];
  dataDirs?: SeaweedfsHelmValuesVolumeDataDirsElement[];
  /**
   * This will automatically create a job for patching Kubernetes resources if the dataDirs type is 'persistentVolumeClaim' and the size has changed.
   *
   * @default {...} (5 keys)
   */
  resizeHook?: SeaweedfsHelmValuesVolumeResizeHook;
  /**
   * "emptyDir" is rejected for idx (the chart fails to render): an ephemeral
   * index is wiped on every restart while the data persists, forcing a full
   * rebuild each start (a fatal crash on older versions). "logs" may still use
   * any of the above or emptyDir.
   * Default {} keeps the index next to the data, so it persists with the data and
   * needs no separate volume. Recommended unless you must split the index onto
   * its own persistent storage.
   *
   * @default {}
   */
  idx?: SeaweedfsHelmValuesVolumeIdx;
  /**
   * Resource requests, limits, etc. for the vol-move-idx initContainer. This
   * should map directly to the value of the resources field for a PodSpec,
   * formatted as a multi-line string. By default no direct resource request
   * is made.
   *
   * @default {}
   */
  idxVolMoveResources?: SeaweedfsHelmValuesVolumeIdxVolMoveResources;
  /**
   * @default {}
   */
  logs?: SeaweedfsHelmValuesVolumeLogs;
  /**
   * limit background compaction or copying speed in mega bytes per second
   *
   * @default "50"
   */
  compactionMBps?: number;
  rack?: unknown;
  id?: unknown;
  dataCenter?: unknown;
  /**
   * Redirect moved or non-local volumes. (default proxy)
   *
   * @default "proxy"
   */
  readMode?: string;
  whiteList?: unknown;
  /**
   * Adjust jpg orientation when uploading.
   *
   * @default false
   */
  imagesFixOrientation?: boolean;
  sidecars?: unknown[];
  /**
   * @default ""
   */
  initContainers?: string;
  /**
   * @default ""
   */
  extraVolumes?: string;
  /**
   * @default ""
   */
  extraVolumeMounts?: string;
  /**
   * Labels to be added to the volume pods
   *
   * @default {}
   */
  podLabels?: SeaweedfsHelmValuesVolumePodLabels;
  /**
   * Annotations to be added to the volume pods
   *
   * @default {}
   */
  podAnnotations?: SeaweedfsHelmValuesVolumePodAnnotations;
  /**
   * Annotations to be added to the volume resources
   *
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesVolumeAnnotations;
  /**
   * Set podManagementPolicy
   *
   * @default "Parallel"
   */
  podManagementPolicy?: string;
  /**
   * Affinity Settings
   * Commenting out or setting as empty the affinity variable, will allow
   * deployment to single node services such as Minikube
   *
   * @default "podAntiAffinity:
  requiredDuringSchedulingIgno..."
   */
  affinity?: string;
  /**
   * Topology Spread Constraints Settings
   * This should map directly to the value of the topologySpreadConstraints
   * for a PodSpec. By Default no constraints are set.
   *
   * @default ""
   */
  topologySpreadConstraints?: string;
  /**
   * Resource requests, limits, etc. for the server cluster placement. This
   * should map directly to the value of the resources field for a PodSpec,
   * formatted as a multi-line string. By default no direct resource request
   * is made.
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * Toleration Settings for server pods
   * This should be a multi-line string matching the Toleration array
   * in a PodSpec.
   *
   * @default ""
   */
  tolerations?: string;
  /**
   * nodeSelector labels for server pod assignment, formatted as a muli-line string.
   * ref: https://kubernetes.io/docs/concepts/configuration/assign-pod-node/#nodeselector
   * Example:
   *
   * @default ""
   */
  nodeSelector?: string;
  /**
   * used to assign priority to server pods
   * ref: https://kubernetes.io/docs/concepts/configuration/pod-priority-preemption/
   *
   * @default ""
   */
  priorityClassName?: string;
  /**
   * used to specify a custom scheduler for volume pods
   * ref: https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/
   *
   * @default ""
   */
  schedulerName?: string;
  /**
   * used to assign a service account.
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/
   *
   * @default ""
   */
  serviceAccountName?: string;
  extraEnvironmentVars?: unknown;
  /**
   * Configure security context for Pod
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * podSecurityContext:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  podSecurityContext?: SeaweedfsHelmValuesVolumePodSecurityContext;
  /**
   * Configure security context for Container
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * containerSecurityContext:
   * capabilities:
   * drop:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  containerSecurityContext?: SeaweedfsHelmValuesVolumeContainerSecurityContext;
  /**
   * used to configure livenessProbe on volume-server containers
   *
   * @default {...} (7 keys)
   */
  livenessProbe?: SeaweedfsHelmValuesVolumeLivenessProbe;
  /**
   * used to configure readinessProbe on volume-server containers
   *
   * @default {...} (7 keys)
   */
  readinessProbe?: SeaweedfsHelmValuesVolumeReadinessProbe;
  /**
   * @default {...} (7 keys)
   */
  ingress?: SeaweedfsHelmValuesVolumeIngress;
  /**
   * @default {...} (6 keys)
   */
  httpRoute?: SeaweedfsHelmValuesVolumeHttpRoute;
};

export type SeaweedfsHelmValuesVolumeDataDirsElement = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
  /**
   * @default "data1"
   */
  name?: string;
  /**
   * @default "hostPath"
   */
  type?: string;
  /**
   * @default "/ssd"
   */
  hostPathPrefix?: string;
  /**
   * @default 0
   */
  maxVolumes?: number;
};

export type SeaweedfsHelmValuesVolumeResizeHook = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default "alpine/k8s:1.28.4"
   */
  image?: string;
  /**
   * nodeSelector and tolerations fall back to the volume server's when unset
   *
   * @default ""
   */
  nodeSelector?: string;
  /**
   * @default ""
   */
  tolerations?: string;
  /**
   * @default ""
   */
  affinity?: string;
};

export type SeaweedfsHelmValuesVolumeIdx = object;

export type SeaweedfsHelmValuesVolumeIdxVolMoveResources = object;

export type SeaweedfsHelmValuesVolumeLogs = object;

export type SeaweedfsHelmValuesVolumePodLabels = object;

export type SeaweedfsHelmValuesVolumePodAnnotations = object;

export type SeaweedfsHelmValuesVolumeAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesVolumePodSecurityContext = object;

export type SeaweedfsHelmValuesVolumeContainerSecurityContext = object;

export type SeaweedfsHelmValuesVolumeLivenessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/healthz","scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesVolumeLivenessProbeHttpGet;
  /**
   * @default 20
   */
  initialDelaySeconds?: number;
  /**
   * @default 90
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 4
   */
  failureThreshold?: number;
  /**
   * @default 30
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesVolumeLivenessProbeHttpGet = {
  /**
   * @default "/healthz"
   */
  path?: string;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesVolumeReadinessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/healthz","scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesVolumeReadinessProbeHttpGet;
  /**
   * @default 15
   */
  initialDelaySeconds?: number;
  /**
   * @default 15
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 100
   */
  failureThreshold?: number;
  /**
   * @default 30
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesVolumeReadinessProbeHttpGet = {
  /**
   * @default "/healthz"
   */
  path?: string;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesVolumeIngress = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default ""
   */
  className?: string;
  /**
   * @default "volume.seaweedfs.local"
   */
  host?: string;
  /**
   * @default "/"
   */
  path?: string;
  /**
   * @default "Prefix"
   */
  pathType?: string;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesVolumeIngressLabels;
  /**
   * nginx.ingress.kubernetes.io/use-regex: "true"
   * nginx.ingress.kubernetes.io/rewrite-target: /$1
   * nginx.ingress.kubernetes.io/auth-type: "basic"
   * nginx.ingress.kubernetes.io/auth-secret: "default/ingress-basic-auth-secret"
   * nginx.ingress.kubernetes.io/auth-realm: 'Authentication Required - SW-Volume'
   * nginx.ingress.kubernetes.io/service-upstream: "true"
   * nginx.ingress.kubernetes.io/enable-rewrite-log: "true"
   * nginx.ingress.kubernetes.io/ssl-redirect: "false"
   * nginx.ingress.kubernetes.io/force-ssl-redirect: "false"
   * nginx.ingress.kubernetes.io/configuration-snippet: |
   * sub_filter '<head>' '<head> <base href="/sw-volume/">'; #add base url
   * sub_filter '="/' '="./';                               #make absolute paths to relative
   * sub_filter '=/' '=./';
   * sub_filter '/seaweedfsstatic' './seaweedfsstatic';
   * sub_filter_once off;
   * Gateway API HTTPRoute, an alternative to the ingress above.
   *
   * @default {"nginx.ingress.kubernetes.io/app-root":"/ui/index.html"}
   */
  annotations?: SeaweedfsHelmValuesVolumeIngressAnnotations;
};

export type SeaweedfsHelmValuesVolumeIngressLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesVolumeIngressAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
  /**
   * @default "/ui/index.html"
   */
  "nginx.ingress.kubernetes.io/app-root"?: string;
};

export type SeaweedfsHelmValuesVolumeHttpRoute = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesVolumeHttpRouteLabels;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesVolumeHttpRouteAnnotations;
  parentRefs?: unknown[];
  hostnames?: unknown[];
  rules?: unknown[];
};

export type SeaweedfsHelmValuesVolumeHttpRouteLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesVolumeHttpRouteAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesVolumes = object;

export type SeaweedfsHelmValuesFiler = {
  /**
   * @default true
   */
  enabled?: boolean;
  imageOverride?: unknown;
  restartPolicy?: unknown;
  /**
   * @default 1
   */
  replicas?: number;
  /**
   * @default 8888
   */
  port?: number;
  /**
   * @default 18888
   */
  grpcPort?: number;
  /**
   * @default 9327
   */
  metricsPort?: number;
  /**
   * Metrics listen IP. If empty, defaults to ipBind
   *
   * @default ""
   */
  metricsIp?: string;
  /**
   * IP address to bind to. Set to 0.0.0.0 to allow external traffic
   *
   * @default "0.0.0.0"
   */
  ipBind?: string;
  loggingOverrideLevel?: unknown;
  /**
   * @default ""
   */
  filerGroup?: string;
  dataCenter?: unknown;
  rack?: unknown;
  /**
   * replication type is XYZ:
   * X number of replica in other data centers
   * Y number of replica in other racks in the same data center
   * Z number of replica in other servers in the same rack
   *
   * @default "000"
   */
  defaultReplicaPlacement?: number;
  /**
   * turn off directory listing
   *
   * @default false
   */
  disableDirListing?: boolean;
  maxMB?: unknown;
  /**
   * encrypt data on volume servers
   *
   * @default false
   */
  encryptVolumeData?: boolean;
  /**
   * Limit sub dir listing size (default 100000)
   *
   * @default 100000
   */
  dirListLimit?: number;
  /**
   * Disable http request, only gRpc operations are allowed
   *
   * @default false
   */
  disableHttp?: boolean;
  extraArgs?: unknown[];
  /**
   * Add a custom notification.toml to configure filer notifications
   * Example:
   * notificationConfig: |-
   * [notification.kafka]
   * enabled = false
   * hosts = [
   * "localhost:9092"
   * ]
   * topic = "seaweedfs_filer"
   * offsetFile = "./last.offset"
   * offsetSaveIntervalSeconds = 10
   *
   * @default ""
   */
  notificationConfig?: string;
  /**
   * Consider replacing with filer.data section below instead.
   * Settings for configuring stateful storage of filer pods.
   * enablePVC will create a pvc for filer for data persistence.
   *
   * @default false
   */
  enablePVC?: boolean;
  /**
   * storage should be set to the disk size of the attached volume.
   *
   * @default "25Gi"
   */
  storage?: string;
  storageClass?: unknown;
  volumeAttributesClassName?: unknown;
  /**
   * You can also use emptyDir storage:
   *
   * @default {...} (4 keys)
   */
  data?: SeaweedfsHelmValuesFilerData;
  /**
   * You can also use emptyDir storage:
   *
   * @default {...} (4 keys)
   */
  logs?: SeaweedfsHelmValuesFilerLogs;
  sidecars?: unknown[];
  /**
   * @default ""
   */
  initContainers?: string;
  /**
   * @default ""
   */
  extraVolumes?: string;
  /**
   * @default ""
   */
  extraVolumeMounts?: string;
  /**
   * Share one process namespace between the containers of the filer pod, so a
   * sidecar can see and signal the filer process, for example to reload its
   * configuration with SIGHUP. The filer is then no longer PID 1.
   *
   * @default false
   */
  shareProcessNamespace?: boolean;
  /**
   * Labels to be added to the filer pods
   *
   * @default {}
   */
  podLabels?: SeaweedfsHelmValuesFilerPodLabels;
  /**
   * Annotations to be added to the filer pods
   * The chart sets checksum/s3config on filer pods; other checksum/* keys can be
   * used for custom rollouts.
   *
   * @default {}
   */
  podAnnotations?: SeaweedfsHelmValuesFilerPodAnnotations;
  /**
   * Annotations to be added to the filer resource
   *
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesFilerAnnotations;
  /**
   * Set podManagementPolicy
   *
   * @default "Parallel"
   */
  podManagementPolicy?: string;
  /**
   * Affinity Settings
   * Commenting out or setting as empty the affinity variable, will allow
   * deployment to single node services such as Minikube
   *
   * @default "podAntiAffinity:
  requiredDuringSchedulingIgno..."
   */
  affinity?: string;
  /**
   * Topology Spread Constraints Settings
   * This should map directly to the value of the topologySpreadConstraints
   * for a PodSpec. By Default no constraints are set.
   *
   * @default ""
   */
  topologySpreadConstraints?: string;
  /**
   * updatePartition is used to control a careful rolling update of SeaweedFS
   * masters.
   *
   * @default 0
   */
  updatePartition?: number;
  /**
   * Resource requests, limits, etc. for the server cluster placement. This
   * should map directly to the value of the resources field for a PodSpec,
   * formatted as a multi-line string. By default no direct resource request
   * is made.
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * Toleration Settings for server pods
   * This should be a multi-line string matching the Toleration array
   * in a PodSpec.
   *
   * @default ""
   */
  tolerations?: string;
  /**
   * nodeSelector labels for server pod assignment, formatted as a muli-line string.
   * ref: https://kubernetes.io/docs/concepts/configuration/assign-pod-node/#nodeselector
   * Example:
   *
   * @default ""
   */
  nodeSelector?: string;
  /**
   * used to assign priority to server pods
   * ref: https://kubernetes.io/docs/concepts/configuration/pod-priority-preemption/
   *
   * @default ""
   */
  priorityClassName?: string;
  /**
   * used to specify a custom scheduler for filer pods
   * ref: https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/
   *
   * @default ""
   */
  schedulerName?: string;
  /**
   * used to assign a service account.
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/
   *
   * @default ""
   */
  serviceAccountName?: string;
  /**
   * Configure security context for Pod
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * podSecurityContext:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  podSecurityContext?: SeaweedfsHelmValuesFilerPodSecurityContext;
  /**
   * Configure security context for Container
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * containerSecurityContext:
   * capabilities:
   * drop:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  containerSecurityContext?: SeaweedfsHelmValuesFilerContainerSecurityContext;
  /**
   * @default {"http":{"enabled":false,"className":"","host":"seaweedfs.cluster.local","path":"/sw-filer/?(.*)","pathType":"ImplementationSpecific","labels":{},"annotations":{},"tls":[]},"grpc":{"enabled":false,"className":"","host":"seaweedfs.cluster.local","path":"/","pathType":"Prefix","labels":{},"annotations":{"nginx.ingress.kubernetes.io/backend-protocol":"GRPC"},"tls":[]}}
   */
  ingresses?: SeaweedfsHelmValuesFilerIngresses;
  /**
   * Gateway API HTTPRoute, an alternative to the ingress above.
   *
   * @default {...} (6 keys)
   */
  httpRoute?: SeaweedfsHelmValuesFilerHttpRoute;
  /**
   * extraEnvVars is a list of extra environment variables to set with the stateful set.
   *
   * @default {...} (11 keys)
   */
  extraEnvironmentVars?: SeaweedfsHelmValuesFilerExtraEnvironmentVars;
  /**
   * used to configure livenessProbe on filer containers
   *
   * @default {...} (7 keys)
   */
  livenessProbe?: SeaweedfsHelmValuesFilerLivenessProbe;
  /**
   * used to configure readinessProbe on filer containers
   *
   * @default {...} (7 keys)
   */
  readinessProbe?: SeaweedfsHelmValuesFilerReadinessProbe;
  /**
   * secret env variables
   *
   * @default {}
   */
  secretExtraEnvironmentVars?: SeaweedfsHelmValuesFilerSecretExtraEnvironmentVars;
  /**
   * @default {...} (12 keys)
   */
  s3?: SeaweedfsHelmValuesFilerS3;
};

export type SeaweedfsHelmValuesFilerData = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
  /**
   * @default "hostPath"
   */
  type?: string;
  /**
   * @default ""
   */
  size?: string;
  /**
   * @default ""
   */
  storageClass?: string;
  /**
   * @default "/storage"
   */
  hostPathPrefix?: string;
};

export type SeaweedfsHelmValuesFilerLogs = {
  /**
   * @default "hostPath"
   */
  type?: string;
  /**
   * @default ""
   */
  size?: string;
  /**
   * @default ""
   */
  storageClass?: string;
  /**
   * @default "/storage"
   */
  hostPathPrefix?: string;
};

export type SeaweedfsHelmValuesFilerPodLabels = object;

export type SeaweedfsHelmValuesFilerPodAnnotations = object;

export type SeaweedfsHelmValuesFilerAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesFilerPodSecurityContext = object;

export type SeaweedfsHelmValuesFilerContainerSecurityContext = object;

export type SeaweedfsHelmValuesFilerIngresses = {
  /**
   * @default {...} (8 keys)
   */
  http?: SeaweedfsHelmValuesFilerIngressesHttp;
  /**
   * @default {...} (8 keys)
   */
  grpc?: SeaweedfsHelmValuesFilerIngressesGrpc;
};

export type SeaweedfsHelmValuesFilerIngressesHttp = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default ""
   */
  className?: string;
  /**
   * @default "seaweedfs.cluster.local"
   */
  host?: string;
  /**
   * @default "/sw-filer/?(.*)"
   */
  path?: string;
  /**
   * @default "ImplementationSpecific"
   */
  pathType?: string;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesFilerIngressesHttpLabels;
  /**
   * nginx.ingress.kubernetes.io/backend-protocol: GRPC
   * nginx.ingress.kubernetes.io/auth-type: "basic"
   * nginx.ingress.kubernetes.io/auth-secret: "default/ingress-basic-auth-secret"
   * nginx.ingress.kubernetes.io/auth-realm: 'Authentication Required - SW-Filer'
   * nginx.ingress.kubernetes.io/service-upstream: "true"
   * nginx.ingress.kubernetes.io/rewrite-target: /$1
   * nginx.ingress.kubernetes.io/use-regex: "true"
   * nginx.ingress.kubernetes.io/enable-rewrite-log: "true"
   * nginx.ingress.kubernetes.io/ssl-redirect: "false"
   * nginx.ingress.kubernetes.io/force-ssl-redirect: "false"
   * nginx.ingress.kubernetes.io/configuration-snippet: |
   * sub_filter '<head>' '<head> <base href="/sw-filer/">'; #add base url
   * sub_filter '="/' '="./';                               #make absolute paths to relative
   * sub_filter '=/' '=./';
   * sub_filter '/seaweedfsstatic' './seaweedfsstatic';
   * sub_filter_once off;
   *
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesFilerIngressesHttpAnnotations;
  tls?: unknown[];
};

export type SeaweedfsHelmValuesFilerIngressesHttpLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesFilerIngressesHttpAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesFilerIngressesGrpc = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default ""
   */
  className?: string;
  /**
   * @default "seaweedfs.cluster.local"
   */
  host?: string;
  /**
   * gRPC methods are called at /<package>.<Service>/<Method>, so route the
   * whole host, not the HTTP UI's regex path.
   *
   * @default "/"
   */
  path?: string;
  /**
   * @default "Prefix"
   */
  pathType?: string;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesFilerIngressesGrpcLabels;
  /**
   * For end-to-end mTLS (the filer's own TLS reaches the client, not
   * terminated at the edge), drop backend-protocol above and use TLS
   * passthrough instead:
   * nginx.ingress.kubernetes.io/ssl-passthrough: "true"
   * Passthrough routes by SNI (set `host` above), ignores `path`, and
   * requires ingress-nginx to run with --enable-ssl-passthrough.
   *
   * @default {"nginx.ingress.kubernetes.io/backend-protocol":"GRPC"}
   */
  annotations?: SeaweedfsHelmValuesFilerIngressesGrpcAnnotations;
  tls?: unknown[];
};

export type SeaweedfsHelmValuesFilerIngressesGrpcLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesFilerIngressesGrpcAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
  /**
   * Ingress terminates TLS and re-originates gRPC (HTTP/2) to the filer.
   *
   * @default "GRPC"
   */
  "nginx.ingress.kubernetes.io/backend-protocol"?: string;
};

export type SeaweedfsHelmValuesFilerHttpRoute = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesFilerHttpRouteLabels;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesFilerHttpRouteAnnotations;
  parentRefs?: unknown[];
  hostnames?: unknown[];
  rules?: unknown[];
};

export type SeaweedfsHelmValuesFilerHttpRouteLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesFilerHttpRouteAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesFilerExtraEnvironmentVars = {
  /**
   * the WEED_MYSQL_* keys and the db credential secret only render while this is "true"
   *
   * @default "false"
   */
  WEED_MYSQL_ENABLED?: boolean;
  /**
   * @default "mysql-db-host"
   */
  WEED_MYSQL_HOSTNAME?: string;
  /**
   * @default "3306"
   */
  WEED_MYSQL_PORT?: number;
  /**
   * @default "sw_database"
   */
  WEED_MYSQL_DATABASE?: string;
  /**
   * @default "5"
   */
  WEED_MYSQL_CONNECTION_MAX_IDLE?: number;
  /**
   * @default "75"
   */
  WEED_MYSQL_CONNECTION_MAX_OPEN?: number;
  /**
   * "refresh" connection every 10 minutes, eliminating mysql closing "old" connections
   *
   * @default "600"
   */
  WEED_MYSQL_CONNECTION_MAX_LIFETIME_SECONDS?: number;
  /**
   * enable usage of memsql as filer backend
   *
   * @default "true"
   */
  WEED_MYSQL_INTERPOLATEPARAMS?: boolean;
  /**
   * if you want to use leveldb2, then should enable "enablePVC". or you may lose your data.
   *
   * @default "true"
   */
  WEED_LEVELDB2_ENABLED?: boolean;
  /**
   * with http DELETE, by default the filer would check whether a folder is empty.
   * recursive_delete will delete all sub folders and files, similar to "rm -Rf"
   *
   * @default "false"
   */
  WEED_FILER_OPTIONS_RECURSIVE_DELETE?: boolean;
  /**
   * directories under this folder will be automatically creating a separate bucket
   *
   * @default "/buckets"
   */
  WEED_FILER_BUCKETS_FOLDER?: string;
};

export type SeaweedfsHelmValuesFilerLivenessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/","scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesFilerLivenessProbeHttpGet;
  /**
   * @default 20
   */
  initialDelaySeconds?: number;
  /**
   * @default 30
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 5
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesFilerLivenessProbeHttpGet = {
  /**
   * @default "/"
   */
  path?: string;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesFilerReadinessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/","scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesFilerReadinessProbeHttpGet;
  /**
   * @default 10
   */
  initialDelaySeconds?: number;
  /**
   * @default 15
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 100
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesFilerReadinessProbeHttpGet = {
  /**
   * @default "/"
   */
  path?: string;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesFilerSecretExtraEnvironmentVars = object;

export type SeaweedfsHelmValuesFilerS3 = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default 8333
   */
  port?: number;
  /**
   * add additional https port
   *
   * @default 0
   */
  httpsPort?: number;
  /**
   * Message queue broker beside the gateway, see s3.mqBroker
   *
   * @default "auto"
   */
  mqBroker?: string;
  /**
   * @default 17777
   */
  mqBrokerPort?: number;
  /**
   * Suffix of the host name, {bucket}.{domainName}
   *
   * @default ""
   */
  domainName?: string;
  /**
   * Seconds the gateway keeps serving after SIGTERM while its health checks
   * return 503 (see s3.preStopSeconds). Added to the filer pod's 60s
   * termination grace period.
   *
   * @default 0
   */
  preStopSeconds?: number;
  /**
   * enable user & permission to s3 (need to inject to all services)
   *
   * @default false
   */
  enableAuth?: boolean;
  existingConfigSecret?: unknown;
  /**
   * Reload the identities file without restarting the filer: a sidecar sends
   * SIGHUP to SeaweedFS when kubelet updates the mounted config Secret, and the
   * pod no longer restarts when the content of existingConfigSecret changes.
   * Needs enableAuth, and turns on shareProcessNamespace. See the README.
   *
   * @default {"enabled":false,"resources":{}}
   */
  configReloader?: SeaweedfsHelmValuesFilerS3ConfigReloader;
  /**
   * To provide explicit credentials for the S3 gateway, set them under
   * the top-level s3.credentials key (not filer.s3.credentials).
   * The s3-secret.yaml template only reads from .Values.s3.credentials.
   *
   * @default {}
   */
  auditLogConfig?: SeaweedfsHelmValuesFilerS3AuditLogConfig;
  /**
   * @default {...} (4 keys)
   */
  createBucketsHook?: SeaweedfsHelmValuesFilerS3CreateBucketsHook;
};

export type SeaweedfsHelmValuesFilerS3ConfigReloader = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
};

export type SeaweedfsHelmValuesFilerS3AuditLogConfig = object;

export type SeaweedfsHelmValuesFilerS3CreateBucketsHook = {
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * nodeSelector and tolerations fall back to filer's when unset
   *
   * @default ""
   */
  nodeSelector?: string;
  /**
   * @default ""
   */
  tolerations?: string;
  /**
   * @default ""
   */
  affinity?: string;
};

export type SeaweedfsHelmValuesS3 = {
  /**
   * @default false
   */
  enabled?: boolean;
  imageOverride?: unknown;
  restartPolicy?: unknown;
  /**
   * @default 1
   */
  replicas?: number;
  /**
   * Deployment update strategy, rendered as the Deployment's strategy
   * ref: https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy
   * Example:
   * updateStrategy:
   * rollingUpdate:
   * maxSurge: 25%
   *
   * @default {}
   */
  updateStrategy?: SeaweedfsHelmValuesS3UpdateStrategy;
  /**
   * Time the s3 pod is given to shut down, including any preStop hook.
   * With preStopSeconds set, it must be at least preStopSeconds + 15 (the
   * in-flight request drain), or the chart refuses to render. A lifecycle
   * preStop hook runs before SIGTERM, so add its duration on top; the chart
   * cannot tell how long an exec hook takes. preStopSeconds replaces a
   * preStop sleep hook.
   *
   * @default 10
   */
  terminationGracePeriodSeconds?: number;
  /**
   * Seconds the gateway keeps serving after SIGTERM while its health checks
   * return 503, so the pod leaves the Service endpoints before it stops
   * listening. 0 stops at once.
   *
   * @default 0
   */
  preStopSeconds?: number;
  /**
   * @default "0.0.0.0"
   */
  bindAddress?: string;
  /**
   * @default 8333
   */
  port?: number;
  /**
   * add additional https port
   *
   * @default 0
   */
  httpsPort?: number;
  tlsSecret?: unknown;
  /**
   * @default 9327
   */
  metricsPort?: number;
  icebergPort?: unknown;
  /**
   * Lance Namespace port; weed serves 9101 by default, 0 disables it
   * (and the worker's Lance container)
   *
   * @default 9101
   */
  lancePort?: number;
  /**
   * Message queue broker beside the gateway: auto runs it only with
   * global.seaweedfs.enableSecurity, which gives it mTLS; true runs it either
   * way, without TLS when security is off; false never does.
   *
   * @default "auto"
   */
  mqBroker?: string;
  /**
   * Its gRPC port, 0 turns it off. Clients and other brokers find the broker
   * through the master and dial the pod IP, so no Service carries this port.
   *
   * @default 17777
   */
  mqBrokerPort?: number;
  loggingOverrideLevel?: unknown;
  /**
   * enable user & permission to s3 (need to inject to all services)
   *
   * @default false
   */
  enableAuth?: boolean;
  existingConfigSecret?: unknown;
  /**
   * Reload the identities file without restarting the gateway: a sidecar sends
   * SIGHUP to SeaweedFS when kubelet updates the mounted config Secret, and the
   * pod no longer restarts when the content of existingConfigSecret changes.
   * Needs enableAuth, and turns on shareProcessNamespace. See the README.
   *
   * @default {"enabled":false,"resources":{}}
   */
  configReloader?: SeaweedfsHelmValuesS3ConfigReloader;
  /**
   * Optionally provide explicit credentials for the S3 gateway.
   * When set, these are used in the generated s3 secret instead of
   * auto-generating random credentials.
   * An identity may instead name an existing Secret to read its keys from. The
   * generated config then references the keys through environment variables, so
   * nothing is looked up at render time and a dry run renders what an install
   * applies. Note the COSI driver parses the config itself and does not resolve
   * those references.
   *
   * @default {}
   */
  auditLogConfig?: SeaweedfsHelmValuesS3AuditLogConfig;
  /**
   * You may specify buckets to be created during the install or upgrade process.
   * Buckets may be exposed publicly by setting `anonymousRead` to `true`
   * ttl format: [1-255][m|h|d|w|M|y] (e.g., 7d)
   * replication (e.g., 001) and disk (e.g., ssd) apply to writes into the bucket
   * removing ttl, replication or disk later keeps the stored rule; set a new value instead
   * objectLock enables S3 Object Lock (irreversible, forces versioning)
   * versioning: Enabled or Suspended (or bool true/false)
   * Suffix of the host name, {bucket}.{domainName}
   *
   * @default ""
   */
  domainName?: string;
  sidecars?: unknown[];
  /**
   * @default ""
   */
  initContainers?: string;
  /**
   * @default ""
   */
  extraVolumes?: string;
  /**
   * @default ""
   */
  extraVolumeMounts?: string;
  /**
   * Share one process namespace between the containers of the s3 pod, so a
   * sidecar can see and signal the gateway process, for example to reload its
   * configuration with SIGHUP. The gateway is then no longer PID 1.
   *
   * @default false
   */
  shareProcessNamespace?: boolean;
  /**
   * Labels to be added to the s3 pods
   *
   * @default {}
   */
  podLabels?: SeaweedfsHelmValuesS3PodLabels;
  /**
   * Annotations to be added to the s3 pods
   * The chart sets checksum/s3config on s3 pods; other checksum/* keys can be
   * used for custom rollouts.
   *
   * @default {}
   */
  podAnnotations?: SeaweedfsHelmValuesS3PodAnnotations;
  /**
   * Annotations to be added to the s3 resources
   *
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesS3Annotations;
  /**
   * Resource requests, limits, etc. for the server cluster placement. This
   * should map directly to the value of the resources field for a PodSpec,
   * formatted as a multi-line string. By default no direct resource request
   * is made.
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * Toleration Settings for server pods
   * This should be a multi-line string matching the Toleration array
   * in a PodSpec.
   *
   * @default ""
   */
  tolerations?: string;
  /**
   * nodeSelector labels for server pod assignment, formatted as a muli-line string.
   * ref: https://kubernetes.io/docs/concepts/configuration/assign-pod-node/#nodeselector
   * Example:
   *
   * @default ""
   */
  nodeSelector?: string;
  /**
   * used to assign priority to server pods
   * ref: https://kubernetes.io/docs/concepts/configuration/pod-priority-preemption/
   *
   * @default ""
   */
  priorityClassName?: string;
  /**
   * used to assign a custom scheduler to server pods
   * ref: https://kubernetes.io/docs/tasks/extend-kubernetes/configure-multiple-schedulers/
   *
   * @default ""
   */
  schedulerName?: string;
  /**
   * used to assign a service account.
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/
   *
   * @default ""
   */
  serviceAccountName?: string;
  /**
   * Configure security context for Pod
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * podSecurityContext:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  podSecurityContext?: SeaweedfsHelmValuesS3PodSecurityContext;
  /**
   * Configure security context for Container
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * containerSecurityContext:
   * capabilities:
   * drop:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  containerSecurityContext?: SeaweedfsHelmValuesS3ContainerSecurityContext;
  /**
   * You can also use emptyDir storage:
   *
   * @default {...} (4 keys)
   */
  logs?: SeaweedfsHelmValuesS3Logs;
  extraEnvironmentVars?: unknown;
  extraArgs?: unknown[];
  /**
   * used to configure livenessProbe on s3 containers
   *
   * @default {...} (7 keys)
   */
  livenessProbe?: SeaweedfsHelmValuesS3LivenessProbe;
  /**
   * used to configure readinessProbe on s3 containers
   *
   * @default {...} (7 keys)
   */
  readinessProbe?: SeaweedfsHelmValuesS3ReadinessProbe;
  /**
   * Lifecycle hooks for the s3 container. A preStop sleep lets the pod leave
   * the Service endpoints before it receives SIGTERM; keep it shorter than
   * terminationGracePeriodSeconds. s3.preStopSeconds does the same from
   * inside the gateway and also fails its health checks.
   * ref: https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/
   * Example:
   * lifecycle:
   * preStop:
   * exec:
   * command: ["sleep", "5"]
   *
   * @default {}
   */
  lifecycle?: SeaweedfsHelmValuesS3Lifecycle;
  /**
   * @default {...} (4 keys)
   */
  createBucketsHook?: SeaweedfsHelmValuesS3CreateBucketsHook;
  /**
   * @default {...} (8 keys)
   */
  ingress?: SeaweedfsHelmValuesS3Ingress;
  /**
   * Gateway API HTTPRoute, an alternative to the ingress above.
   *
   * @default {...} (6 keys)
   */
  httpRoute?: SeaweedfsHelmValuesS3HttpRoute;
  /**
   * Service settings
   *
   * @default {...} (5 keys)
   */
  service?: SeaweedfsHelmValuesS3Service;
  /**
   * @default {...} (8 keys)
   */
  icebergIngress?: SeaweedfsHelmValuesS3IcebergIngress;
  /**
   * @default {...} (8 keys)
   */
  lanceIngress?: SeaweedfsHelmValuesS3LanceIngress;
};

export type SeaweedfsHelmValuesS3UpdateStrategy = object;

export type SeaweedfsHelmValuesS3ConfigReloader = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
};

export type SeaweedfsHelmValuesS3AuditLogConfig = object;

export type SeaweedfsHelmValuesS3PodLabels = object;

export type SeaweedfsHelmValuesS3PodAnnotations = object;

export type SeaweedfsHelmValuesS3Annotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesS3PodSecurityContext = object;

export type SeaweedfsHelmValuesS3ContainerSecurityContext = object;

export type SeaweedfsHelmValuesS3Logs = {
  /**
   * @default "hostPath"
   */
  type?: string;
  /**
   * @default ""
   */
  size?: string;
  /**
   * @default ""
   */
  storageClass?: string;
  /**
   * @default "/storage"
   */
  hostPathPrefix?: string;
};

export type SeaweedfsHelmValuesS3LivenessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/status","scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesS3LivenessProbeHttpGet;
  /**
   * @default 20
   */
  initialDelaySeconds?: number;
  /**
   * @default 60
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 20
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesS3LivenessProbeHttpGet = {
  /**
   * @default "/status"
   */
  path?: string;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesS3ReadinessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/status","scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesS3ReadinessProbeHttpGet;
  /**
   * @default 15
   */
  initialDelaySeconds?: number;
  /**
   * @default 15
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 100
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesS3ReadinessProbeHttpGet = {
  /**
   * @default "/status"
   */
  path?: string;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesS3Lifecycle = object;

export type SeaweedfsHelmValuesS3CreateBucketsHook = {
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * nodeSelector and tolerations fall back to filer's when unset
   *
   * @default ""
   */
  nodeSelector?: string;
  /**
   * @default ""
   */
  tolerations?: string;
  /**
   * @default ""
   */
  affinity?: string;
};

export type SeaweedfsHelmValuesS3Ingress = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default ""
   */
  className?: string;
  /**
   * @default "seaweedfs.cluster.local"
   */
  host?: string;
  /**
   * @default "/"
   */
  path?: string;
  /**
   * @default "Prefix"
   */
  pathType?: string;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesS3IngressLabels;
  /**
   * additional ingress annotations for the s3 endpoint
   *
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesS3IngressAnnotations;
  tls?: unknown[];
};

export type SeaweedfsHelmValuesS3IngressLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesS3IngressAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesS3HttpRoute = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesS3HttpRouteLabels;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesS3HttpRouteAnnotations;
  parentRefs?: unknown[];
  hostnames?: unknown[];
  rules?: unknown[];
};

export type SeaweedfsHelmValuesS3HttpRouteLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesS3HttpRouteAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesS3Service = {
  /**
   * @default "ClusterIP"
   */
  type?: string;
  /**
   * used only when type is LoadBalancer
   *
   * @default ""
   */
  loadBalancerClass?: string;
  /**
   * @default ""
   */
  loadBalancerIP?: string;
  loadBalancerSourceRanges?: unknown[];
  /**
   * fixed nodePorts, used only when type is NodePort or LoadBalancer
   *
   * @default {...} (5 keys)
   */
  nodePorts?: SeaweedfsHelmValuesS3ServiceNodePorts;
};

export type SeaweedfsHelmValuesS3ServiceNodePorts = {
  http?: unknown;
  https?: unknown;
  iceberg?: unknown;
  lance?: unknown;
  metrics?: unknown;
};

export type SeaweedfsHelmValuesS3IcebergIngress = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default ""
   */
  className?: string;
  /**
   * @default "seaweedfs-iceberg.cluster.local"
   */
  host?: string;
  /**
   * @default "/"
   */
  path?: string;
  /**
   * @default "Prefix"
   */
  pathType?: string;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesS3IcebergIngressLabels;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesS3IcebergIngressAnnotations;
  tls?: unknown[];
};

export type SeaweedfsHelmValuesS3IcebergIngressLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesS3IcebergIngressAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesS3LanceIngress = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default ""
   */
  className?: string;
  /**
   * @default "seaweedfs-lance.cluster.local"
   */
  host?: string;
  /**
   * @default "/"
   */
  path?: string;
  /**
   * @default "Prefix"
   */
  pathType?: string;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesS3LanceIngressLabels;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesS3LanceIngressAnnotations;
  tls?: unknown[];
};

export type SeaweedfsHelmValuesS3LanceIngressLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesS3LanceIngressAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesSftp = {
  /**
   * @default false
   */
  enabled?: boolean;
  imageOverride?: unknown;
  restartPolicy?: unknown;
  /**
   * @default 1
   */
  replicas?: number;
  /**
   * @default "0.0.0.0"
   */
  bindAddress?: string;
  /**
   * Default SFTP port
   *
   * @default 2022
   */
  port?: number;
  /**
   * @default 9327
   */
  metricsPort?: number;
  /**
   * If empty, defaults to bindAddress
   *
   * @default ""
   */
  metricsIp?: string;
  loggingOverrideLevel?: unknown;
  /**
   * SSH server configuration
   * Optional path to a single SSH host key file; the server fails to start if set but missing. Host keys come from hostKeysFolder by default.
   *
   * @default ""
   */
  sshPrivateKey?: string;
  /**
   * path to folder containing SSH private key files for host authentication
   *
   * @default "/etc/sw/ssh"
   */
  hostKeysFolder?: string;
  /**
   * Comma-separated list of allowed auth methods: password, publickey, certificate
   *
   * @default "password,publickey"
   */
  authMethods?: string;
  /**
   * Maximum number of authentication attempts per connection
   *
   * @default 6
   */
  maxAuthTries?: number;
  /**
   * Message displayed before authentication
   *
   * @default "SeaweedFS SFTP Server"
   */
  bannerMessage?: string;
  /**
   * Timeout for authentication
   *
   * @default "2m"
   */
  loginGraceTime?: string;
  /**
   * Interval for sending keep-alive messages
   *
   * @default "5s"
   */
  clientAliveInterval?: string;
  /**
   * Maximum number of missed keep-alive messages before disconnecting
   *
   * @default 3
   */
  clientAliveCountMax?: number;
  /**
   * Prefer to read and write to volumes in this data center
   *
   * @default ""
   */
  dataCenter?: string;
  /**
   * Default to /tmp/seaweedfs-sftp-<port>.sock
   *
   * @default ""
   */
  localSocket?: string;
  /**
   * User authentication
   *
   * @default false
   */
  enableAuth?: boolean;
  existingConfigSecret?: unknown;
  existingSshConfigSecret?: unknown;
  /**
   * SSH user-certificate authentication (CA-signed user certs). Mirrors
   * OpenSSH `TrustedUserCAKeys` and MinIO `--sftp=trusted-user-ca-key`.
   * Add "certificate" to `authMethods` to activate; when active, plain
   * public keys are rejected on the public-key channel.
   * Inline CA public keys in OpenSSH authorized_keys format (one per
   * line). Ignored when `existingCAKeysSecret` is set.
   *
   * @default ""
   */
  trustedUserCAKeys?: string;
  existingCAKeysSecret?: unknown;
  sidecars?: unknown[];
  /**
   * @default ""
   */
  initContainers?: string;
  /**
   * @default ""
   */
  extraVolumes?: string;
  /**
   * @default ""
   */
  extraVolumeMounts?: string;
  /**
   * @default {}
   */
  podLabels?: SeaweedfsHelmValuesSftpPodLabels;
  /**
   * @default {}
   */
  podAnnotations?: SeaweedfsHelmValuesSftpPodAnnotations;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesSftpAnnotations;
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * @default ""
   */
  tolerations?: string;
  /**
   * @default ""
   */
  nodeSelector?: string;
  /**
   * @default ""
   */
  priorityClassName?: string;
  /**
   * @default ""
   */
  schedulerName?: string;
  /**
   * @default ""
   */
  serviceAccountName?: string;
  /**
   * Configure security context for Pod
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * podSecurityContext:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  podSecurityContext?: SeaweedfsHelmValuesSftpPodSecurityContext;
  /**
   * Configure security context for Container
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * containerSecurityContext:
   * capabilities:
   * drop:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  containerSecurityContext?: SeaweedfsHelmValuesSftpContainerSecurityContext;
  /**
   * @default {"type":"hostPath","hostPathPrefix":"/storage"}
   */
  logs?: SeaweedfsHelmValuesSftpLogs;
  /**
   * @default {}
   */
  extraEnvironmentVars?: SeaweedfsHelmValuesSftpExtraEnvironmentVars;
  /**
   * Health checks
   * Health checks for SFTP - using tcpSocket instead of httpGet
   *
   * @default {...} (6 keys)
   */
  livenessProbe?: SeaweedfsHelmValuesSftpLivenessProbe;
  /**
   * Health checks for SFTP - using tcpSocket instead of httpGet
   *
   * @default {...} (6 keys)
   */
  readinessProbe?: SeaweedfsHelmValuesSftpReadinessProbe;
  /**
   * Service settings
   *
   * @default {...} (5 keys)
   */
  service?: SeaweedfsHelmValuesSftpService;
};

export type SeaweedfsHelmValuesSftpPodLabels = object;

export type SeaweedfsHelmValuesSftpPodAnnotations = object;

export type SeaweedfsHelmValuesSftpAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesSftpPodSecurityContext = object;

export type SeaweedfsHelmValuesSftpContainerSecurityContext = object;

export type SeaweedfsHelmValuesSftpLogs = {
  /**
   * @default "hostPath"
   */
  type?: string;
  /**
   * @default "/storage"
   */
  hostPathPrefix?: string;
};

export type SeaweedfsHelmValuesSftpExtraEnvironmentVars = object;

export type SeaweedfsHelmValuesSftpLivenessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default 20
   */
  initialDelaySeconds?: number;
  /**
   * @default 60
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 20
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesSftpReadinessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default 15
   */
  initialDelaySeconds?: number;
  /**
   * @default 15
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 100
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesSftpService = {
  /**
   * @default "ClusterIP"
   */
  type?: string;
  /**
   * used only when type is LoadBalancer
   *
   * @default ""
   */
  loadBalancerClass?: string;
  /**
   * @default ""
   */
  loadBalancerIP?: string;
  loadBalancerSourceRanges?: unknown[];
  /**
   * fixed nodePorts, used only when type is NodePort or LoadBalancer
   *
   * @default {"sftp":null,"metrics":null}
   */
  nodePorts?: SeaweedfsHelmValuesSftpServiceNodePorts;
};

export type SeaweedfsHelmValuesSftpServiceNodePorts = {
  sftp?: unknown;
  metrics?: unknown;
};

export type SeaweedfsHelmValuesAdmin = {
  /**
   * @default false
   */
  enabled?: boolean;
  imageOverride?: unknown;
  restartPolicy?: unknown;
  /**
   * @default 1
   */
  replicas?: number;
  /**
   * Default admin port
   *
   * @default 12535
   */
  port?: number;
  /**
   * Default gRPC port for worker connections
   *
   * @default 22535
   */
  grpcPort?: number;
  /**
   * Legacy compat port: admin also serves HTTP and worker gRPC (legacyPort +
   * 10000) on this port so workers and clients from before the 23646 -> 12535
   * default change keep connecting during migration. 0 disables. The flag is
   * only passed to the binary when the value differs from its 23646 default,
   * so the chart keeps installing on releases that predate -port.legacy.
   *
   * @default 23646
   */
  legacyPort?: number;
  /**
   * IP address the admin server listens on. Since `weed admin` 4.46 defaults to
   * loopback (127.0.0.1), the chart must bind a non-loopback address for the
   * kubelet's httpGet readiness/liveness probes (which dial the pod IP) to ever
   * succeed. "0.0.0.0" restores the pre-4.46 behaviour of listening on all
   * interfaces. A non-loopback address requires authentication: set
   * admin.secret.adminPassword or admin.secret.existingSecret, supply
   * WEED_ADMIN_PASSWORD via admin.extraEnvironmentVars /
   * admin.secretExtraEnvironmentVars, or opt out with admin.allowInsecureBind;
   * otherwise the admin container will exit with a clear error rather than
   * silently staying unready. The whole
   * 127.0.0.0/8 range and ::1 are treated as loopback (matching weed admin).
   * Set to a loopback address only if you also replace the httpGet probes.
   * Note: the -ip flag requires SeaweedFS 4.46 or newer; pinning
   * admin.imageOverride to an older image is not supported with this chart.
   *
   * @default "0.0.0.0"
   */
  ip?: string;
  loggingOverrideLevel?: unknown;
  /**
   * @default false
   */
  allowInsecureBind?: boolean;
  /**
   * Admin authentication
   *
   * @default {...} (5 keys)
   */
  secret?: SeaweedfsHelmValuesAdminSecret;
  /**
   * Data directory for admin configuration and maintenance data
   * If empty, configuration is kept in memory only
   *
   * @default ""
   */
  dataDir?: string;
  /**
   * Master servers to connect to
   * If empty, uses global.seaweedfs.masterServer or auto-discovers from master statefulset
   *
   * @default ""
   */
  masters?: string;
  /**
   * URL path prefix when running behind a reverse proxy under a subdirectory
   * Example: "/seaweedfs-admin" makes the UI available at /seaweedfs-admin/
   * If empty and ingress is enabled with a non-root path, the ingress path is used automatically
   *
   * @default ""
   */
  urlPrefix?: string;
  extraArgs?: unknown[];
  /**
   * Storage configuration
   * volumeAttributesClassName (optional) needs Kubernetes 1.34+, or 1.31+ with the VolumeAttributesClass feature gate.
   *
   * @default {...} (7 keys)
   */
  data?: SeaweedfsHelmValuesAdminData;
  /**
   * @default {...} (7 keys)
   */
  logs?: SeaweedfsHelmValuesAdminLogs;
  sidecars?: unknown[];
  /**
   * @default ""
   */
  initContainers?: string;
  /**
   * @default ""
   */
  extraVolumes?: string;
  /**
   * @default ""
   */
  extraVolumeMounts?: string;
  /**
   * @default {}
   */
  podLabels?: SeaweedfsHelmValuesAdminPodLabels;
  /**
   * @default {}
   */
  podAnnotations?: SeaweedfsHelmValuesAdminPodAnnotations;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesAdminAnnotations;
  /**
   * Set podManagementPolicy
   *
   * @default "Parallel"
   */
  podManagementPolicy?: string;
  /**
   * Affinity Settings
   * Commenting out or setting as empty the affinity variable, will allow
   * deployment to single node services such as Minikube
   *
   * @default "podAntiAffinity:
  requiredDuringSchedulingIgno..."
   */
  affinity?: string;
  /**
   * Topology Spread Constraints Settings
   * This should map directly to the value of the topologySpreadConstraints
   * for a PodSpec. By Default no constraints are set.
   *
   * @default ""
   */
  topologySpreadConstraints?: string;
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * @default ""
   */
  tolerations?: string;
  /**
   * @default ""
   */
  nodeSelector?: string;
  /**
   * @default ""
   */
  priorityClassName?: string;
  /**
   * @default ""
   */
  schedulerName?: string;
  /**
   * @default ""
   */
  serviceAccountName?: string;
  /**
   * Configure security context for Pod
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * podSecurityContext:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  podSecurityContext?: SeaweedfsHelmValuesAdminPodSecurityContext;
  /**
   * Configure security context for Container
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * containerSecurityContext:
   * capabilities:
   * drop:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  containerSecurityContext?: SeaweedfsHelmValuesAdminContainerSecurityContext;
  /**
   * @default {}
   */
  extraEnvironmentVars?: SeaweedfsHelmValuesAdminExtraEnvironmentVars;
  /**
   * secret env variables (e.g. for injecting OIDC client secret from a Kubernetes Secret)
   *
   * @default {}
   */
  secretExtraEnvironmentVars?: SeaweedfsHelmValuesAdminSecretExtraEnvironmentVars;
  /**
   * Health checks
   *
   * @default {...} (7 keys)
   */
  livenessProbe?: SeaweedfsHelmValuesAdminLivenessProbe;
  /**
   * @default {...} (7 keys)
   */
  readinessProbe?: SeaweedfsHelmValuesAdminReadinessProbe;
  /**
   * @default {...} (8 keys)
   */
  ingress?: SeaweedfsHelmValuesAdminIngress;
  /**
   * Gateway API HTTPRoute, an alternative to the ingress above.
   *
   * @default {...} (6 keys)
   */
  httpRoute?: SeaweedfsHelmValuesAdminHttpRoute;
  /**
   * @default {...} (6 keys)
   */
  service?: SeaweedfsHelmValuesAdminService;
  /**
   * ServiceMonitor annotations (separate from pod/deployment annotations)
   *
   * @default {"annotations":{}}
   */
  serviceMonitor?: SeaweedfsHelmValuesAdminServiceMonitor;
};

export type SeaweedfsHelmValuesAdminSecret = {
  /**
   * Name of an existing secret containing admin credentials. If set, adminUser and adminPassword below are ignored.
   *
   * @default ""
   */
  existingSecret?: string;
  /**
   * Key in the existing secret for the admin username. Required if existingSecret is set.
   *
   * @default ""
   */
  userKey?: string;
  /**
   * Key in the existing secret for the admin password. Required if existingSecret is set.
   *
   * @default ""
   */
  pwKey?: string;
  /**
   * @default "admin"
   */
  adminUser?: string;
  /**
   * If empty, authentication is disabled.
   *
   * @default ""
   */
  adminPassword?: string;
};

export type SeaweedfsHelmValuesAdminData = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
  /**
   * Options: "hostPath", "persistentVolumeClaim", "emptyDir", "existingClaim"
   *
   * @default "emptyDir"
   */
  type?: string;
  /**
   * @default "10Gi"
   */
  size?: string;
  /**
   * @default ""
   */
  storageClass?: string;
  /**
   * @default ""
   */
  volumeAttributesClassName?: string;
  /**
   * @default "/storage"
   */
  hostPathPrefix?: string;
  /**
   * @default ""
   */
  claimName?: string;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesAdminDataAnnotations;
};

export type SeaweedfsHelmValuesAdminDataAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAdminLogs = {
  /**
   * Options: "hostPath", "persistentVolumeClaim", "emptyDir", "existingClaim"
   *
   * @default "emptyDir"
   */
  type?: string;
  /**
   * @default "5Gi"
   */
  size?: string;
  /**
   * @default ""
   */
  storageClass?: string;
  /**
   * @default ""
   */
  volumeAttributesClassName?: string;
  /**
   * @default "/storage"
   */
  hostPathPrefix?: string;
  /**
   * @default ""
   */
  claimName?: string;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesAdminLogsAnnotations;
};

export type SeaweedfsHelmValuesAdminLogsAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAdminPodLabels = object;

export type SeaweedfsHelmValuesAdminPodAnnotations = object;

export type SeaweedfsHelmValuesAdminAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAdminPodSecurityContext = object;

export type SeaweedfsHelmValuesAdminContainerSecurityContext = object;

export type SeaweedfsHelmValuesAdminExtraEnvironmentVars = object;

export type SeaweedfsHelmValuesAdminSecretExtraEnvironmentVars = object;

export type SeaweedfsHelmValuesAdminLivenessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/health","scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesAdminLivenessProbeHttpGet;
  /**
   * @default 20
   */
  initialDelaySeconds?: number;
  /**
   * @default 60
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 5
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesAdminLivenessProbeHttpGet = {
  /**
   * @default "/health"
   */
  path?: string;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesAdminReadinessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/health","scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesAdminReadinessProbeHttpGet;
  /**
   * @default 15
   */
  initialDelaySeconds?: number;
  /**
   * @default 15
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 3
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesAdminReadinessProbeHttpGet = {
  /**
   * @default "/health"
   */
  path?: string;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesAdminIngress = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default "nginx"
   */
  className?: string;
  /**
   * @default "admin.seaweedfs.local"
   */
  host?: string;
  /**
   * @default "/"
   */
  path?: string;
  /**
   * @default "Prefix"
   */
  pathType?: string;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesAdminIngressLabels;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesAdminIngressAnnotations;
  tls?: unknown[];
};

export type SeaweedfsHelmValuesAdminIngressLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAdminIngressAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAdminHttpRoute = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default {}
   */
  labels?: SeaweedfsHelmValuesAdminHttpRouteLabels;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesAdminHttpRouteAnnotations;
  parentRefs?: unknown[];
  hostnames?: unknown[];
  rules?: unknown[];
};

export type SeaweedfsHelmValuesAdminHttpRouteLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAdminHttpRouteAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAdminService = {
  /**
   * @default "ClusterIP"
   */
  type?: string;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesAdminServiceAnnotations;
  /**
   * used only when type is LoadBalancer
   *
   * @default ""
   */
  loadBalancerClass?: string;
  /**
   * @default ""
   */
  loadBalancerIP?: string;
  loadBalancerSourceRanges?: unknown[];
  /**
   * fixed nodePorts, used only when type is NodePort or LoadBalancer
   *
   * @default {"http":null,"grpc":null}
   */
  nodePorts?: SeaweedfsHelmValuesAdminServiceNodePorts;
};

export type SeaweedfsHelmValuesAdminServiceAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAdminServiceNodePorts = {
  http?: unknown;
  grpc?: unknown;
};

export type SeaweedfsHelmValuesAdminServiceMonitor = {
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesAdminServiceMonitorAnnotations;
};

export type SeaweedfsHelmValuesAdminServiceMonitorAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesVector = {
  /**
   * @default false
   */
  enabled?: boolean;
  imageOverride?: unknown;
  /**
   * @default 1
   */
  replicas?: number;
  /**
   * @default 8090
   */
  port?: number;
  /**
   * @default 0
   */
  metricsPort?: number;
  /**
   * @default ""
   */
  masters?: string;
  extraArgs?: unknown[];
  /**
   * @default {}
   */
  extraEnvironmentVars?: SeaweedfsHelmValuesVectorExtraEnvironmentVars;
  /**
   * @default {}
   */
  podLabels?: SeaweedfsHelmValuesVectorPodLabels;
  /**
   * @default {}
   */
  podAnnotations?: SeaweedfsHelmValuesVectorPodAnnotations;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesVectorAnnotations;
  /**
   * Kubernetes nodeSelector (arbitrary label key/value pairs)
   */
  nodeSelector?: Record<string, string>;
  /**
   * Kubernetes tolerations (standard Toleration objects)
   */
  tolerations?: unknown[];
  /**
   * Kubernetes affinity (standard Affinity object)
   */
  affinity?: Record<string, unknown>;
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * @default {}
   */
  podSecurityContext?: SeaweedfsHelmValuesVectorPodSecurityContext;
  /**
   * @default {"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}
   */
  containerSecurityContext?: SeaweedfsHelmValuesVectorContainerSecurityContext;
  /**
   * @default {"annotations":{}}
   */
  serviceMonitor?: SeaweedfsHelmValuesVectorServiceMonitor;
  createBuckets?: unknown[];
  /**
   * @default {...} (12 keys)
   */
  bucketHook?: SeaweedfsHelmValuesVectorBucketHook;
};

export type SeaweedfsHelmValuesVectorExtraEnvironmentVars = object;

export type SeaweedfsHelmValuesVectorPodLabels = object;

export type SeaweedfsHelmValuesVectorPodAnnotations = object;

export type SeaweedfsHelmValuesVectorAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesVectorPodSecurityContext = object;

export type SeaweedfsHelmValuesVectorContainerSecurityContext = {
  /**
   * @default false
   */
  allowPrivilegeEscalation?: boolean;
  /**
   * @default {"drop":["ALL"]}
   */
  capabilities?: SeaweedfsHelmValuesVectorContainerSecurityContextCapabilities;
};

export type SeaweedfsHelmValuesVectorContainerSecurityContextCapabilities = {
  drop?: string[];
};

export type SeaweedfsHelmValuesVectorServiceMonitor = {
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesVectorServiceMonitorAnnotations;
};

export type SeaweedfsHelmValuesVectorServiceMonitorAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesVectorBucketHook = {
  /**
   * @default {"seccompProfile":{"type":"RuntimeDefault"}}
   */
  podSecurityContext?: SeaweedfsHelmValuesVectorBucketHookPodSecurityContext;
  /**
   * @default {"allowPrivilegeEscalation":false,"readOnlyRootFilesystem":true,"capabilities":{"drop":["ALL"]}}
   */
  containerSecurityContext?: SeaweedfsHelmValuesVectorBucketHookContainerSecurityContext;
  /**
   * @default "amazon/aws-cli:2.39.6"
   */
  image?: string;
  /**
   * @default ""
   */
  endpoint?: string;
  /**
   * @default "us-east-1"
   */
  region?: string;
  /**
   * @default ""
   */
  credentialsSecret?: string;
  /**
   * @default "AWS_ACCESS_KEY_ID"
   */
  accessKeyKey?: string;
  /**
   * @default "AWS_SECRET_ACCESS_KEY"
   */
  secretKeyKey?: string;
  /**
   * @default "AWS_SESSION_TOKEN"
   */
  sessionTokenKey?: string;
  /**
   * @default ""
   */
  caBundleSecret?: string;
  /**
   * @default "tls.crt"
   */
  caBundleKey?: string;
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
};

export type SeaweedfsHelmValuesVectorBucketHookPodSecurityContext = {
  /**
   * @default {"type":"RuntimeDefault"}
   */
  seccompProfile?: SeaweedfsHelmValuesVectorBucketHookPodSecurityContextSeccompProfile;
};

export type SeaweedfsHelmValuesVectorBucketHookPodSecurityContextSeccompProfile =
  {
    /**
     * @default "RuntimeDefault"
     */
    type?: string;
  };

export type SeaweedfsHelmValuesVectorBucketHookContainerSecurityContext = {
  /**
   * @default false
   */
  allowPrivilegeEscalation?: boolean;
  /**
   * @default true
   */
  readOnlyRootFilesystem?: boolean;
  /**
   * @default {"drop":["ALL"]}
   */
  capabilities?: SeaweedfsHelmValuesVectorBucketHookContainerSecurityContextCapabilities;
};

export type SeaweedfsHelmValuesVectorBucketHookContainerSecurityContextCapabilities =
  {
    drop?: string[];
  };

export type SeaweedfsHelmValuesWorker = {
  /**
   * @default false
   */
  enabled?: boolean;
  imageOverride?: unknown;
  restartPolicy?: unknown;
  /**
   * @default 1
   */
  replicas?: number;
  loggingOverrideLevel?: unknown;
  /**
   * @default 9327
   */
  metricsPort?: number;
  /**
   * If empty, defaults to 0.0.0.0
   *
   * @default ""
   */
  metricsIp?: string;
  /**
   * The lance_* jobs run in their own container, /usr/bin/weed-worker.
   * amd64/arm64 only; pin mixed clusters with worker.affinity/nodeSelector.
   * Admin tells it the filers and the S3 gateways' Lance namespaces; it reads
   * security.toml. The Lance namespace knows it by a token derived from
   * jwt.filer_signing.key, which the chart renders only with
   * global.seaweedfs.securityConfig.jwtSigning.filerWrite: true. When S3 has
   * identities, set it, or the namespace lists the worker no tables and the
   * lance_* jobs find nothing to do. It also makes the filer accept only signed
   * HTTP writes, so clients writing to the filer's HTTP API directly need a JWT
   * signed with that key.
   * Metrics port for the Lance worker container; the Go worker keeps metricsPort
   *
   * @default 9328
   */
  lanceMetricsPort?: number;
  /**
   * Admin server to connect to
   *
   * @default ""
   */
  adminServer?: string;
  /**
   * @default "all"
   */
  jobType?: string;
  /**
   * Maximum number of concurrent detection requests
   *
   * @default 1
   */
  maxDetect?: number;
  /**
   * Maximum number of concurrent execution jobs
   *
   * @default 4
   */
  maxExecute?: number;
  /**
   * Working directory for task execution
   *
   * @default "/tmp/seaweedfs-worker"
   */
  workingDir?: string;
  extraArgs?: unknown[];
  /**
   * Note: Workers use Deployment, so use "emptyDir", "hostPath", or "existingClaim"
   * Do NOT use "persistentVolumeClaim" - use "existingClaim" with pre-provisioned PVC instead
   *
   * @default {"type":"emptyDir","hostPathPrefix":"/storage","claimName":""}
   */
  data?: SeaweedfsHelmValuesWorkerData;
  /**
   * @default {"type":"emptyDir","hostPathPrefix":"/storage","claimName":""}
   */
  logs?: SeaweedfsHelmValuesWorkerLogs;
  sidecars?: unknown[];
  /**
   * @default ""
   */
  initContainers?: string;
  /**
   * @default ""
   */
  extraVolumes?: string;
  /**
   * @default ""
   */
  extraVolumeMounts?: string;
  /**
   * @default {}
   */
  podLabels?: SeaweedfsHelmValuesWorkerPodLabels;
  /**
   * @default {}
   */
  podAnnotations?: SeaweedfsHelmValuesWorkerPodAnnotations;
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesWorkerAnnotations;
  /**
   * Affinity Settings
   * Commenting out or setting as empty the affinity variable, will allow
   * deployment to single node services such as Minikube
   *
   * @default "podAntiAffinity:
  requiredDuringSchedulingIgno..."
   */
  affinity?: string;
  /**
   * Topology Spread Constraints Settings
   * This should map directly to the value of the topologySpreadConstraints
   * for a PodSpec. By Default no constraints are set.
   *
   * @default ""
   */
  topologySpreadConstraints?: string;
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * Resources for the worker-lance sidecar. Falls back to worker.resources if unset.
   *
   * @default {}
   */
  lanceResources?: SeaweedfsHelmValuesWorkerLanceResources;
  /**
   * @default ""
   */
  tolerations?: string;
  /**
   * @default ""
   */
  nodeSelector?: string;
  /**
   * @default ""
   */
  priorityClassName?: string;
  /**
   * @default ""
   */
  schedulerName?: string;
  /**
   * @default ""
   */
  serviceAccountName?: string;
  /**
   * Configure security context for Pod
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * podSecurityContext:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  podSecurityContext?: SeaweedfsHelmValuesWorkerPodSecurityContext;
  /**
   * Configure security context for Container
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * containerSecurityContext:
   * capabilities:
   * drop:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  containerSecurityContext?: SeaweedfsHelmValuesWorkerContainerSecurityContext;
  /**
   * @default {}
   */
  extraEnvironmentVars?: SeaweedfsHelmValuesWorkerExtraEnvironmentVars;
  /**
   * Health checks for worker pods
   * Workers expose /health (liveness) and /ready (readiness) endpoints on the metricsPort
   *
   * @default {...} (7 keys)
   */
  livenessProbe?: SeaweedfsHelmValuesWorkerLivenessProbe;
  /**
   * @default {...} (7 keys)
   */
  readinessProbe?: SeaweedfsHelmValuesWorkerReadinessProbe;
  /**
   * ServiceMonitor annotations (separate from pod/deployment annotations)
   *
   * @default {"annotations":{}}
   */
  serviceMonitor?: SeaweedfsHelmValuesWorkerServiceMonitor;
};

export type SeaweedfsHelmValuesWorkerData = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
  /**
   * @default "emptyDir"
   */
  type?: string;
  /**
   * @default "/storage"
   */
  hostPathPrefix?: string;
  /**
   * For existingClaim type
   *
   * @default ""
   */
  claimName?: string;
};

export type SeaweedfsHelmValuesWorkerLogs = {
  /**
   * @default "emptyDir"
   */
  type?: string;
  /**
   * @default "/storage"
   */
  hostPathPrefix?: string;
  /**
   * For existingClaim type
   *
   * @default ""
   */
  claimName?: string;
};

export type SeaweedfsHelmValuesWorkerPodLabels = object;

export type SeaweedfsHelmValuesWorkerPodAnnotations = object;

export type SeaweedfsHelmValuesWorkerAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesWorkerLanceResources = object;

export type SeaweedfsHelmValuesWorkerPodSecurityContext = object;

export type SeaweedfsHelmValuesWorkerContainerSecurityContext = object;

export type SeaweedfsHelmValuesWorkerExtraEnvironmentVars = object;

export type SeaweedfsHelmValuesWorkerLivenessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/health","port":"metrics"}
   */
  httpGet?: SeaweedfsHelmValuesWorkerLivenessProbeHttpGet;
  /**
   * @default 30
   */
  initialDelaySeconds?: number;
  /**
   * @default 60
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 5
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesWorkerLivenessProbeHttpGet = {
  /**
   * @default "/health"
   */
  path?: string;
  /**
   * @default "metrics"
   */
  port?: string;
};

export type SeaweedfsHelmValuesWorkerReadinessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/ready","port":"metrics"}
   */
  httpGet?: SeaweedfsHelmValuesWorkerReadinessProbeHttpGet;
  /**
   * @default 20
   */
  initialDelaySeconds?: number;
  /**
   * @default 15
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 3
   */
  failureThreshold?: number;
  /**
   * @default 10
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesWorkerReadinessProbeHttpGet = {
  /**
   * @default "/ready"
   */
  path?: string;
  /**
   * @default "metrics"
   */
  port?: string;
};

export type SeaweedfsHelmValuesWorkerServiceMonitor = {
  /**
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesWorkerServiceMonitorAnnotations;
};

export type SeaweedfsHelmValuesWorkerServiceMonitorAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAllInOne = {
  /**
   * @default false
   */
  enabled?: boolean;
  imageOverride?: unknown;
  /**
   * @default "Always"
   */
  restartPolicy?: string;
  /**
   * Number of replicas (note: multiple replicas may require shared storage)
   *
   * @default 1
   */
  replicas?: number;
  /**
   * Core configuration
   * Connection idle seconds
   *
   * @default 30
   */
  idleTimeout?: number;
  /**
   * Current volume server's data center name
   *
   * @default ""
   */
  dataCenter?: string;
  /**
   * Current volume server's rack name
   *
   * @default ""
   */
  rack?: string;
  /**
   * Comma separated IP addresses having write permission
   *
   * @default ""
   */
  whiteList?: string;
  /**
   * Disable HTTP requests, only gRPC operations are allowed
   *
   * @default false
   */
  disableHttp?: boolean;
  /**
   * Prometheus metrics listen port
   *
   * @default 9324
   */
  metricsPort?: number;
  /**
   * Metrics listen IP. If empty, defaults to bindAddress
   *
   * @default ""
   */
  metricsIp?: string;
  loggingOverrideLevel?: unknown;
  extraArgs?: unknown[];
  /**
   * For single replica, Recreate is recommended to avoid data conflicts.
   * For multiple replicas with RollingUpdate, you MUST use shared storage
   * (e.g., data.type: persistentVolumeClaim with ReadWriteMany access mode)
   * to avoid data loss or inconsistency between pods.
   *
   * @default {"type":"Recreate"}
   */
  updateStrategy?: SeaweedfsHelmValuesAllInOneUpdateStrategy;
  /**
   * Note: Most parameters below default to null, which means they inherit from
   * the global s3.* settings. Set explicit values here to override for allInOne only.
   *
   * @default {...} (12 keys)
   */
  s3?: SeaweedfsHelmValuesAllInOneS3;
  /**
   * Note: Most parameters below default to null, which means they inherit from
   * the global sftp.* settings. Set explicit values here to override for allInOne only.
   *
   * @default {...} (15 keys)
   */
  sftp?: SeaweedfsHelmValuesAllInOneSftp;
  /**
   * Service settings
   *
   * @default {...} (7 keys)
   */
  service?: SeaweedfsHelmValuesAllInOneService;
  /**
   * filer.ingress settings. The templates automatically detect all-in-one mode
   * and point to the correct service (seaweedfs-all-in-one instead of
   * seaweedfs-s3 or seaweedfs-filer).
   * Storage configuration
   *
   * @default {...} (8 keys)
   */
  data?: SeaweedfsHelmValuesAllInOneData;
  /**
   * Health checks
   *
   * @default {...} (7 keys)
   */
  readinessProbe?: SeaweedfsHelmValuesAllInOneReadinessProbe;
  /**
   * @default {...} (7 keys)
   */
  livenessProbe?: SeaweedfsHelmValuesAllInOneLivenessProbe;
  /**
   * Additional resources
   * Additional environment variables
   *
   * @default {}
   */
  extraEnvironmentVars?: SeaweedfsHelmValuesAllInOneExtraEnvironmentVars;
  /**
   * Secret environment variables (for database credentials, etc.)
   * Example:
   * secretExtraEnvironmentVars:
   * WEED_POSTGRES_USERNAME:
   * secretKeyRef:
   * WEED_POSTGRES_PASSWORD:
   * secretKeyRef:
   * key: password
   *
   * @default {}
   */
  secretExtraEnvironmentVars?: SeaweedfsHelmValuesAllInOneSecretExtraEnvironmentVars;
  /**
   * Additional volume mounts
   *
   * @default ""
   */
  extraVolumeMounts?: string;
  /**
   * Additional volumes
   *
   * @default ""
   */
  extraVolumes?: string;
  /**
   * Init containers
   *
   * @default ""
   */
  initContainers?: string;
  /**
   * Sidecar containers
   *
   * @default ""
   */
  sidecars?: string;
  /**
   * Annotations for the deployment
   *
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesAllInOneAnnotations;
  /**
   * The chart sets checksum/master-config and checksum/s3config on all-in-one
   * pods; other checksum/* keys can be used for custom rollouts.
   * Annotations for the pods
   *
   * @default {}
   */
  podAnnotations?: SeaweedfsHelmValuesAllInOnePodAnnotations;
  /**
   * Labels for the pods
   *
   * @default {}
   */
  podLabels?: SeaweedfsHelmValuesAllInOnePodLabels;
  /**
   * Scheduling configuration
   * Affinity Settings
   * Commenting out or setting as empty the affinity variable, will allow
   * deployment to single node services such as Minikube
   *
   * @default "podAntiAffinity:
  requiredDuringSchedulingIgno..."
   */
  affinity?: string;
  /**
   * Topology Spread Constraints Settings
   * This should map directly to the value of the topologySpreadConstraints
   * for a PodSpec. By Default no constraints are set.
   *
   * @default ""
   */
  topologySpreadConstraints?: string;
  /**
   * Toleration Settings for pods
   * This should be a multi-line string matching the Toleration array
   * in a PodSpec.
   *
   * @default ""
   */
  tolerations?: string;
  /**
   * nodeSelector labels for pod assignment, formatted as a muli-line string.
   * ref: https://kubernetes.io/docs/concepts/configuration/assign-pod-node/#nodeselector
   *
   * @default ""
   */
  nodeSelector?: string;
  /**
   * Used to assign priority to pods
   * ref: https://kubernetes.io/docs/concepts/configuration/pod-priority-preemption/
   *
   * @default ""
   */
  priorityClassName?: string;
  /**
   * Used to assign a custom scheduler to pods
   * ref: https://kubernetes.io/docs/tasks/extend-kubernetes/configure-multiple-schedulers/
   *
   * @default ""
   */
  schedulerName?: string;
  /**
   * Used to assign a service account.
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/
   *
   * @default ""
   */
  serviceAccountName?: string;
  /**
   * Configure security context for Pod
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * podSecurityContext:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  podSecurityContext?: SeaweedfsHelmValuesAllInOnePodSecurityContext;
  /**
   * Configure security context for Container
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * containerSecurityContext:
   * capabilities:
   * drop:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  containerSecurityContext?: SeaweedfsHelmValuesAllInOneContainerSecurityContext;
  /**
   * Resource management
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
};

export type SeaweedfsHelmValuesAllInOneUpdateStrategy = {
  /**
   * @default "Recreate"
   */
  type?: string;
};

export type SeaweedfsHelmValuesAllInOneS3 = {
  /**
   * Whether to enable S3 gateway
   *
   * @default false
   */
  enabled?: boolean;
  port?: unknown;
  httpsPort?: unknown;
  mqBroker?: unknown;
  mqBrokerPort?: unknown;
  domainName?: unknown;
  /**
   * Enable user & permission to S3
   *
   * @default false
   */
  enableAuth?: boolean;
  existingConfigSecret?: unknown;
  auditLogConfig?: unknown;
  preStopSeconds?: unknown;
  trafficDistribution?: unknown;
  /**
   * @default {...} (4 keys)
   */
  createBucketsHook?: SeaweedfsHelmValuesAllInOneS3CreateBucketsHook;
};

export type SeaweedfsHelmValuesAllInOneS3CreateBucketsHook = {
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * nodeSelector and tolerations fall back to allInOne's when unset
   *
   * @default ""
   */
  nodeSelector?: string;
  /**
   * @default ""
   */
  tolerations?: string;
  /**
   * @default ""
   */
  affinity?: string;
};

export type SeaweedfsHelmValuesAllInOneSftp = {
  /**
   * Whether to enable SFTP server
   *
   * @default false
   */
  enabled?: boolean;
  port?: unknown;
  sshPrivateKey?: unknown;
  hostKeysFolder?: unknown;
  authMethods?: unknown;
  maxAuthTries?: unknown;
  bannerMessage?: unknown;
  loginGraceTime?: unknown;
  clientAliveInterval?: unknown;
  clientAliveCountMax?: unknown;
  /**
   * Enable SFTP authentication
   *
   * @default false
   */
  enableAuth?: boolean;
  existingConfigSecret?: unknown;
  existingSshConfigSecret?: unknown;
  trustedUserCAKeys?: unknown;
  existingCAKeysSecret?: unknown;
};

export type SeaweedfsHelmValuesAllInOneService = {
  /**
   * Annotations for the service
   *
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesAllInOneServiceAnnotations;
  /**
   * Service type (ClusterIP, NodePort, LoadBalancer)
   *
   * @default "ClusterIP"
   */
  type?: string;
  /**
   * Internal traffic policy
   *
   * @default "Cluster"
   */
  internalTrafficPolicy?: string;
  /**
   * used only when type is LoadBalancer
   *
   * @default ""
   */
  loadBalancerClass?: string;
  /**
   * @default ""
   */
  loadBalancerIP?: string;
  loadBalancerSourceRanges?: unknown[];
  /**
   * fixed nodePorts, used only when type is NodePort or LoadBalancer
   *
   * @default {...} (10 keys)
   */
  nodePorts?: SeaweedfsHelmValuesAllInOneServiceNodePorts;
};

export type SeaweedfsHelmValuesAllInOneServiceAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAllInOneServiceNodePorts = {
  master?: unknown;
  masterGrpc?: unknown;
  volume?: unknown;
  volumeGrpc?: unknown;
  filer?: unknown;
  filerGrpc?: unknown;
  s3?: unknown;
  s3Https?: unknown;
  sftp?: unknown;
  metrics?: unknown;
};

export type SeaweedfsHelmValuesAllInOneData = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
  /**
   * Options: "hostPath", "persistentVolumeClaim", "emptyDir", "existingClaim"
   *
   * @default "emptyDir"
   */
  type?: string;
  /**
   * Path prefix for hostPath volumes
   *
   * @default "/mnt/data"
   */
  hostPathPrefix?: string;
  /**
   * Name of the PVC to use (for existingClaim type)
   *
   * @default "seaweedfs-data-pvc"
   */
  claimName?: string;
  size?: unknown;
  storageClass?: unknown;
  volumeAttributesClassName?: unknown;
  accessModes?: unknown[];
  /**
   * Annotations for the PVC
   *
   * @default {}
   */
  annotations?: SeaweedfsHelmValuesAllInOneDataAnnotations;
};

export type SeaweedfsHelmValuesAllInOneDataAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAllInOneReadinessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/cluster/status","port":9333,"scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesAllInOneReadinessProbeHttpGet;
  /**
   * @default 10
   */
  initialDelaySeconds?: number;
  /**
   * @default 15
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 3
   */
  failureThreshold?: number;
  /**
   * @default 5
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesAllInOneReadinessProbeHttpGet = {
  /**
   * @default "/cluster/status"
   */
  path?: string;
  /**
   * @default 9333
   */
  port?: number;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesAllInOneLivenessProbe = {
  /**
   * @default true
   */
  enabled?: boolean;
  /**
   * @default {"path":"/cluster/status","port":9333,"scheme":"HTTP"}
   */
  httpGet?: SeaweedfsHelmValuesAllInOneLivenessProbeHttpGet;
  /**
   * @default 20
   */
  initialDelaySeconds?: number;
  /**
   * @default 30
   */
  periodSeconds?: number;
  /**
   * @default 1
   */
  successThreshold?: number;
  /**
   * @default 5
   */
  failureThreshold?: number;
  /**
   * @default 5
   */
  timeoutSeconds?: number;
};

export type SeaweedfsHelmValuesAllInOneLivenessProbeHttpGet = {
  /**
   * @default "/cluster/status"
   */
  path?: string;
  /**
   * @default 9333
   */
  port?: number;
  /**
   * @default "HTTP"
   */
  scheme?: string;
};

export type SeaweedfsHelmValuesAllInOneExtraEnvironmentVars = object;

export type SeaweedfsHelmValuesAllInOneSecretExtraEnvironmentVars = object;

export type SeaweedfsHelmValuesAllInOneAnnotations = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type SeaweedfsHelmValuesAllInOnePodAnnotations = object;

export type SeaweedfsHelmValuesAllInOnePodLabels = object;

export type SeaweedfsHelmValuesAllInOnePodSecurityContext = object;

export type SeaweedfsHelmValuesAllInOneContainerSecurityContext = object;

export type SeaweedfsHelmValuesCosi = {
  /**
   * @default false
   */
  enabled?: boolean;
  /**
   * @default "ghcr.io/seaweedfs/seaweedfs-cosi-driver:v0.5.1"
   */
  image?: string;
  /**
   * @default "seaweedfs.objectstorage.k8s.io"
   */
  driverName?: string;
  /**
   * @default "seaweedfs"
   */
  bucketClassName?: string;
  /**
   * Optional parameters to pass to the default BucketClass (e.g., diskType for tiered storage)
   *
   * @default {}
   */
  bucketClassParameters?: SeaweedfsHelmValuesCosiBucketClassParameters;
  /**
   * @default ""
   */
  endpoint?: string;
  /**
   * @default ""
   */
  region?: string;
  /**
   * @default {"image":"gcr.io/k8s-staging-sig-storage/objectstorage-sidecar:v20250711-controllerv0.2.0-rc1-80-gc2f6e65","resources":{}}
   */
  sidecar?: SeaweedfsHelmValuesCosiSidecar;
  /**
   * enable user & permission to s3 (need to inject to all services)
   *
   * @default false
   */
  enableAuth?: boolean;
  existingConfigSecret?: unknown;
  /**
   * Configure security context for Pod
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * podSecurityContext:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  podSecurityContext?: SeaweedfsHelmValuesCosiPodSecurityContext;
  /**
   * Configure security context for Container
   * ref: https://kubernetes.io/docs/tasks/configure-pod-container/security-context/
   * Example:
   * containerSecurityContext:
   * capabilities:
   * drop:
   * seccompProfile:
   * type: RuntimeDefault
   *
   * @default {}
   */
  containerSecurityContext?: SeaweedfsHelmValuesCosiContainerSecurityContext;
  /**
   * used to assign a custom scheduler to cosi pods
   * ref: https://kubernetes.io/docs/tasks/extend-kubernetes/configure-multiple-schedulers/
   *
   * @default ""
   */
  schedulerName?: string;
  /**
   * @default ""
   */
  extraVolumes?: string;
  /**
   * @default ""
   */
  extraVolumeMounts?: string;
  /**
   * Resource requests, limits, etc. for the server cluster placement. This
   * should map directly to the value of the resources field for a PodSpec,
   * formatted as a multi-line string. By default no direct resource request
   * is made.
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
};

export type SeaweedfsHelmValuesCosiBucketClassParameters = object;

export type SeaweedfsHelmValuesCosiSidecar = {
  /**
   * @default "gcr.io/k8s-staging-sig-storage/objectstorage-si..."
   */
  image?: string;
  /**
   * Resource requests, limits, etc. for the server cluster placement. This
   * should map directly to the value of the resources field for a PodSpec,
   * formatted as a multi-line string. By default no direct resource request
   * is made.
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
};

export type SeaweedfsHelmValuesCosiPodSecurityContext = object;

export type SeaweedfsHelmValuesCosiContainerSecurityContext = object;

export type SeaweedfsHelmValuesCertificates = {
  /**
   * @default "SeaweedFS CA"
   */
  commonName?: string;
  dnsNames?: unknown[];
  ipAddresses?: unknown[];
  /**
   * @default "RSA"
   */
  keyAlgorithm?: string;
  /**
   * @default 2048
   */
  keySize?: number;
  /**
   * 90d
   *
   * @default "2160h"
   */
  duration?: string;
  /**
   * 15d
   *
   * @default "360h"
   */
  renewBefore?: string;
  /**
   * @default {"duration":"87600h","renewBefore":"720h"}
   */
  ca?: SeaweedfsHelmValuesCertificatesCa;
  /**
   * @default {"enabled":false}
   */
  externalCertificates?: SeaweedfsHelmValuesCertificatesExternalCertificates;
};

export type SeaweedfsHelmValuesCertificatesCa = {
  /**
   * 10 years
   *
   * @default "87600h"
   */
  duration?: string;
  /**
   * 30d
   *
   * @default "720h"
   */
  renewBefore?: string;
};

export type SeaweedfsHelmValuesCertificatesExternalCertificates = {
  /**
   * This will avoid the need to use cert-manager and will rely on providing your own external certificates and CA
   * you will need to store your provided certificates in the secret read by the different services:
   * seaweedfs-master-cert, seaweedfs-filer-cert, etc. Can see any statefulset definition to see secret names
   *
   * @default false
   */
  enabled?: boolean;
};

export type SeaweedfsHelmValuesCommonLabels = object;

export type SeaweedfsHelmValuesPodLabels = object;

export type SeaweedfsHelmValuesPodAnnotations = object;

export type SeaweedfsHelmValuesNetworkPolicy = {
  /**
   * Opt-in. While false the chart renders no NetworkPolicy objects at all and
   * the cluster default (usually allow-all) applies. Turn this on for a
   * namespace with a default-deny policy, where the components otherwise
   * cannot reach each other and the install hangs.
   * This alone covers a default-deny that only restricts ingress. If yours has
   * Egress in its policyTypes as well - the usual baseline - the components
   * still cannot resolve DNS or reach each other, and you need egress.enabled
   * below too, together with an extraEgress entry for the filer store.
   *
   * @default false
   */
  enabled?: boolean;
  extraIngress?: unknown[];
  /**
   * @default {...} (6 keys)
   */
  egress?: SeaweedfsHelmValuesNetworkPolicyEgress;
  /**
   * Rules only ever add access. To restrict a component to the sources you
   * list, set allowReleasePods: false on it: its policy then drops the rule
   * admitting every pod of the release and keeps only the global and its own
   * extraIngress (none at all denies all ingress). Re-admit any peers it still
   * needs - workers, for example, dial admin's gRPC port (and legacyPort +
   * 10000 while legacyPort is set):
   *
   * @default {}
   */
  components?: SeaweedfsHelmValuesNetworkPolicyComponents;
};

export type SeaweedfsHelmValuesNetworkPolicyEgress = {
  /**
   * Egress is a separate opt-in: the chart knows the addresses of its own
   * components, but not where your filer store (MySQL, Postgres, Redis,
   * ...), notification sink or remote tier lives. Enabling this without
   * listing those under extraEgress will cut the filer off from its store.
   * It cannot be on by default either. In a namespace with no default-deny,
   * egress rules would take the components from "may reach anything" down to
   * "may reach the peers listed here", which is the same breakage from the
   * other direction. Required if your default-deny covers egress.
   *
   * @default false
   */
  enabled?: boolean;
  /**
   * Every component resolves its peers by DNS name, so this is required
   * for the release to function at all.
   * The defaults below are CoreDNS as kubeadm, kind and the managed offerings
   * from AWS, Google and Azure install it. OpenShift runs its resolver
   * elsewhere and needs both overridden:
   * A node-local DNS cache is not a pod peer at all - the resolver address is
   * a link-local IP - so name it with an ipBlock in extraEgress instead.
   *
   * @default true
   */
  allowDNS?: boolean;
  /**
   * @default {"matchLabels":{"kubernetes.io/metadata.name":"kube-system"}}
   */
  dnsNamespaceSelector?: SeaweedfsHelmValuesNetworkPolicyEgressDnsNamespaceSelector;
  /**
   * @default {"matchLabels":{"k8s-app":"kube-dns"}}
   */
  dnsPodSelector?: SeaweedfsHelmValuesNetworkPolicyEgressDnsPodSelector;
  /**
   * The COSI sidecar watches the COSI custom resources and the volume resize
   * hook shells out to kubectl. Only those two get this rule - no seaweedfs
   * component itself speaks to the Kubernetes API. The resize hook's policy,
   * and with it this requirement, only appears on an upgrade that actually
   * grows a volume PVC.
   *
   * @default {"enabled":true,"cidrs":[],"ports":[443,6443]}
   */
  kubeApiServer?: SeaweedfsHelmValuesNetworkPolicyEgressKubeApiServer;
  extraEgress?: unknown[];
};

export type SeaweedfsHelmValuesNetworkPolicyEgressDnsNamespaceSelector = {
  /**
   * @default {"kubernetes.io/metadata.name":"kube-system"}
   */
  matchLabels?: SeaweedfsHelmValuesNetworkPolicyEgressDnsNamespaceSelectorMatchLabels;
};

export type SeaweedfsHelmValuesNetworkPolicyEgressDnsNamespaceSelectorMatchLabels =
  {
    /**
     * @default "kube-system"
     */
    "kubernetes.io/metadata.name"?: string;
  };

export type SeaweedfsHelmValuesNetworkPolicyEgressDnsPodSelector = {
  /**
   * @default {"k8s-app":"kube-dns"}
   */
  matchLabels?: SeaweedfsHelmValuesNetworkPolicyEgressDnsPodSelectorMatchLabels;
};

export type SeaweedfsHelmValuesNetworkPolicyEgressDnsPodSelectorMatchLabels = {
  /**
   * @default "kube-dns"
   */
  "k8s-app"?: string;
};

export type SeaweedfsHelmValuesNetworkPolicyEgressKubeApiServer = {
  /**
   * @default true
   */
  enabled?: boolean;
  cidrs?: unknown[];
  ports?: number[];
};

export type SeaweedfsHelmValuesNetworkPolicyComponents = object;

export type SeaweedfsHelmValues = {
  /**
   * @default {"imageRegistry":"","imagePullSecrets":"","seaweedfs":{"createClusterRole":true,"image":{"repository":"","name":"chrislusf/seaweedfs"},"license":{"existingSecret":"","secretKey":"seaweed-license.json","mountPath":"/etc/seaweedfs/license"},"imagePullPolicy":"IfNotPresent","restartPolicy":"Always","loggingLevel":1,"tmpDir":{"sizeLimit":""},"enableSecurity":false,"masterServer":null,"securityConfig":{"jwtSigning":{"volumeWrite":true,"volumeRead":false,"filerWrite":false,"filerRead":false,"expiresAfterSeconds":{"volumeWrite":0,"volumeRead":0,"filerWrite":0,"filerRead":0}}},"volumeHttps":{"enabled":false},"serviceAccountName":"seaweedfs","serviceAccountAnnotations":{},"automountServiceAccountToken":true,"certificates":{"duration":"87600h","renewBefore":"720h","alphacrds":false},"monitoring":{"enabled":false,"gatewayHost":null,"gatewayPort":null,"additionalLabels":{}},"enableReplication":false,"replicationPlacement":"001","extraEnvironmentVars":{"WEED_CLUSTER_DEFAULT":"sw","WEED_CLUSTER_SW_MASTER":"{{ include \"seaweedfs.cluster.masterAddress\" . }}","WEED_CLUSTER_SW_FILER":"{{ include \"seaweedfs.cluster.filerAddress\" . }}"}}}
   */
  global?: SeaweedfsHelmValuesGlobal;
  /**
   * Deploy every namespaced object into this existing namespace instead of the
   * release one. Changing it on an installed release moves regular namespaced
   * objects only: claims and the data behind them are left behind or deleted,
   * hook resources stay in the old namespace, and the generated S3 and DB
   * Secrets are not recreated — migrate claims, copy the Secrets, and clean up
   * the old hook resources by hand first. The default hostPath storage is
   * node-local as well: stop the old workloads and plan the hostPath data
   * migration, or the new pods can come up empty on other nodes or share the
   * same directories concurrently.
   *
   * @default ""
   */
  namespaceOverride?: string;
  /**
   * @default {"registry":"","repository":"","tag":""}
   */
  image?: SeaweedfsHelmValuesImage;
  /**
   * @default {...} (49 keys)
   */
  master?: SeaweedfsHelmValuesMaster;
  /**
   * @default {...} (51 keys)
   */
  volume?: SeaweedfsHelmValuesVolume;
  /**
   * Map of named volume groups for topology-aware deployments.
   * Each key inherits all fields from the `volume` section but can override
   * them locally—for example, replicas, nodeSelector, dataCenter, etc.
   * To switch entirely to this scheme, set `volume.enabled: false`
   * and define one entry per zone/data-center under `volumes`.
   *
   * @default {}
   */
  volumes?: SeaweedfsHelmValuesVolumes;
  /**
   * @default {...} (54 keys)
   */
  filer?: SeaweedfsHelmValuesFiler;
  /**
   * @default {...} (50 keys)
   */
  s3?: SeaweedfsHelmValuesS3;
  /**
   * @default {...} (44 keys)
   */
  sftp?: SeaweedfsHelmValuesSftp;
  /**
   * @default {...} (43 keys)
   */
  admin?: SeaweedfsHelmValuesAdmin;
  /**
   * @default {...} (20 keys)
   */
  vector?: SeaweedfsHelmValuesVector;
  /**
   * @default {...} (38 keys)
   */
  worker?: SeaweedfsHelmValuesWorker;
  /**
   * All-in-one deployment configuration
   *
   * @default {...} (39 keys)
   */
  allInOne?: SeaweedfsHelmValuesAllInOne;
  /**
   * Deploy Kubernetes COSI Driver for SeaweedFS
   * Requires COSI CRDs and controller to be installed in the cluster
   * For more information, visit: https://container-object-storage-interface.github.io/docs/deployment-guide
   *
   * @default {...} (16 keys)
   */
  cosi?: SeaweedfsHelmValuesCosi;
  /**
   * @default {...} (9 keys)
   */
  certificates?: SeaweedfsHelmValuesCertificates;
  /**
   * Labels added to the metadata of every object, except pods and volumeClaimTemplates.
   * A map, or a template string rendering to one.
   *
   * @default {}
   */
  commonLabels?: SeaweedfsHelmValuesCommonLabels;
  /**
   * Labels to be added to all the created pods
   *
   * @default {}
   */
  podLabels?: SeaweedfsHelmValuesPodLabels;
  /**
   * Annotations to be added to all the created pods
   * The chart sets checksum/master-config and checksum/s3config on pods whose
   * rendered ConfigMaps or Secrets should trigger rollouts. Other checksum/* keys
   * can be used for custom rollout annotations.
   *
   * @default {}
   */
  podAnnotations?: SeaweedfsHelmValuesPodAnnotations;
  /**
   * @default {...} (4 keys)
   */
  networkPolicy?: SeaweedfsHelmValuesNetworkPolicy;
};

export type SeaweedfsHelmParameters = {
  "global.imageRegistry"?: string;
  "global.imagePullSecrets"?: string;
  "global.seaweedfs.createClusterRole"?: string;
  "global.seaweedfs.image.repository"?: string;
  "global.seaweedfs.image.name"?: string;
  "global.seaweedfs.license.existingSecret"?: string;
  "global.seaweedfs.license.secretKey"?: string;
  "global.seaweedfs.license.mountPath"?: string;
  "global.seaweedfs.imagePullPolicy"?: string;
  "global.seaweedfs.restartPolicy"?: string;
  "global.seaweedfs.loggingLevel"?: string;
  "global.seaweedfs.tmpDir.sizeLimit"?: string;
  "global.seaweedfs.enableSecurity"?: string;
  "global.seaweedfs.masterServer"?: string;
  "global.seaweedfs.securityConfig.jwtSigning.volumeWrite"?: string;
  "global.seaweedfs.securityConfig.jwtSigning.volumeRead"?: string;
  "global.seaweedfs.securityConfig.jwtSigning.filerWrite"?: string;
  "global.seaweedfs.securityConfig.jwtSigning.filerRead"?: string;
  "global.seaweedfs.securityConfig.jwtSigning.expiresAfterSeconds.volumeWrite"?: string;
  "global.seaweedfs.securityConfig.jwtSigning.expiresAfterSeconds.volumeRead"?: string;
  "global.seaweedfs.securityConfig.jwtSigning.expiresAfterSeconds.filerWrite"?: string;
  "global.seaweedfs.securityConfig.jwtSigning.expiresAfterSeconds.filerRead"?: string;
  "global.seaweedfs.volumeHttps.enabled"?: string;
  "global.seaweedfs.serviceAccountName"?: string;
  "global.seaweedfs.automountServiceAccountToken"?: string;
  "global.seaweedfs.certificates.duration"?: string;
  "global.seaweedfs.certificates.renewBefore"?: string;
  "global.seaweedfs.certificates.alphacrds"?: string;
  "global.seaweedfs.monitoring.enabled"?: string;
  "global.seaweedfs.monitoring.gatewayHost"?: string;
  "global.seaweedfs.monitoring.gatewayPort"?: string;
  "global.seaweedfs.enableReplication"?: string;
  "global.seaweedfs.replicationPlacement"?: string;
  "global.seaweedfs.extraEnvironmentVars.WEED_CLUSTER_DEFAULT"?: string;
  "global.seaweedfs.extraEnvironmentVars.WEED_CLUSTER_SW_MASTER"?: string;
  "global.seaweedfs.extraEnvironmentVars.WEED_CLUSTER_SW_FILER"?: string;
  namespaceOverride?: string;
  "image.registry"?: string;
  "image.repository"?: string;
  "image.tag"?: string;
  "master.enabled"?: string;
  "master.imageOverride"?: string;
  "master.restartPolicy"?: string;
  "master.replicas"?: string;
  "master.port"?: string;
  "master.grpcPort"?: string;
  "master.metricsPort"?: string;
  "master.metricsIp"?: string;
  "master.ipBind"?: string;
  "master.volumePreallocate"?: string;
  "master.volumeSizeLimitMB"?: string;
  "master.loggingOverrideLevel"?: string;
  "master.garbageThreshold"?: string;
  "master.metricsIntervalSec"?: string;
  "master.defaultReplication"?: string;
  "master.disableHttp"?: string;
  "master.resumeState"?: string;
  "master.raftHashicorp"?: string;
  "master.raftBootstrap"?: string;
  "master.electionTimeout"?: string;
  "master.heartbeatInterval"?: string;
  "master.extraArgs"?: string;
  "master.config"?: string;
  "master.data.type"?: string;
  "master.data.size"?: string;
  "master.data.storageClass"?: string;
  "master.data.hostPathPrefix"?: string;
  "master.logs.type"?: string;
  "master.logs.size"?: string;
  "master.logs.storageClass"?: string;
  "master.logs.hostPathPrefix"?: string;
  "master.sidecars"?: string;
  "master.initContainers"?: string;
  "master.extraVolumes"?: string;
  "master.extraVolumeMounts"?: string;
  "master.podManagementPolicy"?: string;
  "master.resources"?: string;
  "master.updatePartition"?: string;
  "master.affinity"?: string;
  "master.topologySpreadConstraints"?: string;
  "master.tolerations"?: string;
  "master.nodeSelector"?: string;
  "master.priorityClassName"?: string;
  "master.schedulerName"?: string;
  "master.serviceAccountName"?: string;
  "master.ingress.enabled"?: string;
  "master.ingress.className"?: string;
  "master.ingress.host"?: string;
  "master.ingress.path"?: string;
  "master.ingress.pathType"?: string;
  "master.ingress.tls"?: string;
  "master.httpRoute.enabled"?: string;
  "master.httpRoute.parentRefs"?: string;
  "master.httpRoute.hostnames"?: string;
  "master.httpRoute.rules"?: string;
  "master.extraEnvironmentVars.WEED_MASTER_VOLUME_GROWTH_COPY_1"?: string;
  "master.extraEnvironmentVars.WEED_MASTER_VOLUME_GROWTH_COPY_2"?: string;
  "master.extraEnvironmentVars.WEED_MASTER_VOLUME_GROWTH_COPY_3"?: string;
  "master.extraEnvironmentVars.WEED_MASTER_VOLUME_GROWTH_COPY_OTHER"?: string;
  "master.livenessProbe.enabled"?: string;
  "master.livenessProbe.httpGet.path"?: string;
  "master.livenessProbe.httpGet.scheme"?: string;
  "master.livenessProbe.initialDelaySeconds"?: string;
  "master.livenessProbe.periodSeconds"?: string;
  "master.livenessProbe.successThreshold"?: string;
  "master.livenessProbe.failureThreshold"?: string;
  "master.livenessProbe.timeoutSeconds"?: string;
  "master.readinessProbe.enabled"?: string;
  "master.readinessProbe.httpGet.path"?: string;
  "master.readinessProbe.httpGet.scheme"?: string;
  "master.readinessProbe.initialDelaySeconds"?: string;
  "master.readinessProbe.periodSeconds"?: string;
  "master.readinessProbe.successThreshold"?: string;
  "master.readinessProbe.failureThreshold"?: string;
  "master.readinessProbe.timeoutSeconds"?: string;
  "volume.enabled"?: string;
  "volume.imageOverride"?: string;
  "volume.restartPolicy"?: string;
  "volume.rust"?: string;
  "volume.port"?: string;
  "volume.grpcPort"?: string;
  "volume.metricsPort"?: string;
  "volume.metricsIp"?: string;
  "volume.ipBind"?: string;
  "volume.replicas"?: string;
  "volume.loggingOverrideLevel"?: string;
  "volume.pulseSeconds"?: string;
  "volume.index"?: string;
  "volume.fileSizeLimitMB"?: string;
  "volume.minFreeSpacePercent"?: string;
  "volume.extraArgs"?: string;
  "volume.dataDirs.name"?: string;
  "volume.dataDirs.type"?: string;
  "volume.dataDirs.hostPathPrefix"?: string;
  "volume.dataDirs.maxVolumes"?: string;
  "volume.resizeHook.enabled"?: string;
  "volume.resizeHook.image"?: string;
  "volume.resizeHook.nodeSelector"?: string;
  "volume.resizeHook.tolerations"?: string;
  "volume.resizeHook.affinity"?: string;
  "volume.compactionMBps"?: string;
  "volume.rack"?: string;
  "volume.id"?: string;
  "volume.dataCenter"?: string;
  "volume.readMode"?: string;
  "volume.whiteList"?: string;
  "volume.imagesFixOrientation"?: string;
  "volume.sidecars"?: string;
  "volume.initContainers"?: string;
  "volume.extraVolumes"?: string;
  "volume.extraVolumeMounts"?: string;
  "volume.podManagementPolicy"?: string;
  "volume.affinity"?: string;
  "volume.topologySpreadConstraints"?: string;
  "volume.resources"?: string;
  "volume.tolerations"?: string;
  "volume.nodeSelector"?: string;
  "volume.priorityClassName"?: string;
  "volume.schedulerName"?: string;
  "volume.serviceAccountName"?: string;
  "volume.extraEnvironmentVars"?: string;
  "volume.livenessProbe.enabled"?: string;
  "volume.livenessProbe.httpGet.path"?: string;
  "volume.livenessProbe.httpGet.scheme"?: string;
  "volume.livenessProbe.initialDelaySeconds"?: string;
  "volume.livenessProbe.periodSeconds"?: string;
  "volume.livenessProbe.successThreshold"?: string;
  "volume.livenessProbe.failureThreshold"?: string;
  "volume.livenessProbe.timeoutSeconds"?: string;
  "volume.readinessProbe.enabled"?: string;
  "volume.readinessProbe.httpGet.path"?: string;
  "volume.readinessProbe.httpGet.scheme"?: string;
  "volume.readinessProbe.initialDelaySeconds"?: string;
  "volume.readinessProbe.periodSeconds"?: string;
  "volume.readinessProbe.successThreshold"?: string;
  "volume.readinessProbe.failureThreshold"?: string;
  "volume.readinessProbe.timeoutSeconds"?: string;
  "volume.ingress.enabled"?: string;
  "volume.ingress.className"?: string;
  "volume.ingress.host"?: string;
  "volume.ingress.path"?: string;
  "volume.ingress.pathType"?: string;
  "volume.ingress.annotations.nginx.ingress.kubernetes.io/app-root"?: string;
  "volume.httpRoute.enabled"?: string;
  "volume.httpRoute.parentRefs"?: string;
  "volume.httpRoute.hostnames"?: string;
  "volume.httpRoute.rules"?: string;
  "filer.enabled"?: string;
  "filer.imageOverride"?: string;
  "filer.restartPolicy"?: string;
  "filer.replicas"?: string;
  "filer.port"?: string;
  "filer.grpcPort"?: string;
  "filer.metricsPort"?: string;
  "filer.metricsIp"?: string;
  "filer.ipBind"?: string;
  "filer.loggingOverrideLevel"?: string;
  "filer.filerGroup"?: string;
  "filer.dataCenter"?: string;
  "filer.rack"?: string;
  "filer.defaultReplicaPlacement"?: string;
  "filer.disableDirListing"?: string;
  "filer.maxMB"?: string;
  "filer.encryptVolumeData"?: string;
  "filer.dirListLimit"?: string;
  "filer.disableHttp"?: string;
  "filer.extraArgs"?: string;
  "filer.notificationConfig"?: string;
  "filer.enablePVC"?: string;
  "filer.storage"?: string;
  "filer.storageClass"?: string;
  "filer.volumeAttributesClassName"?: string;
  "filer.data.type"?: string;
  "filer.data.size"?: string;
  "filer.data.storageClass"?: string;
  "filer.data.hostPathPrefix"?: string;
  "filer.logs.type"?: string;
  "filer.logs.size"?: string;
  "filer.logs.storageClass"?: string;
  "filer.logs.hostPathPrefix"?: string;
  "filer.sidecars"?: string;
  "filer.initContainers"?: string;
  "filer.extraVolumes"?: string;
  "filer.extraVolumeMounts"?: string;
  "filer.shareProcessNamespace"?: string;
  "filer.podManagementPolicy"?: string;
  "filer.affinity"?: string;
  "filer.topologySpreadConstraints"?: string;
  "filer.updatePartition"?: string;
  "filer.resources"?: string;
  "filer.tolerations"?: string;
  "filer.nodeSelector"?: string;
  "filer.priorityClassName"?: string;
  "filer.schedulerName"?: string;
  "filer.serviceAccountName"?: string;
  "filer.ingresses.http.enabled"?: string;
  "filer.ingresses.http.className"?: string;
  "filer.ingresses.http.host"?: string;
  "filer.ingresses.http.path"?: string;
  "filer.ingresses.http.pathType"?: string;
  "filer.ingresses.http.tls"?: string;
  "filer.ingresses.grpc.enabled"?: string;
  "filer.ingresses.grpc.className"?: string;
  "filer.ingresses.grpc.host"?: string;
  "filer.ingresses.grpc.path"?: string;
  "filer.ingresses.grpc.pathType"?: string;
  "filer.ingresses.grpc.annotations.nginx.ingress.kubernetes.io/backend-protocol"?: string;
  "filer.ingresses.grpc.tls"?: string;
  "filer.httpRoute.enabled"?: string;
  "filer.httpRoute.parentRefs"?: string;
  "filer.httpRoute.hostnames"?: string;
  "filer.httpRoute.rules"?: string;
  "filer.extraEnvironmentVars.WEED_MYSQL_ENABLED"?: string;
  "filer.extraEnvironmentVars.WEED_MYSQL_HOSTNAME"?: string;
  "filer.extraEnvironmentVars.WEED_MYSQL_PORT"?: string;
  "filer.extraEnvironmentVars.WEED_MYSQL_DATABASE"?: string;
  "filer.extraEnvironmentVars.WEED_MYSQL_CONNECTION_MAX_IDLE"?: string;
  "filer.extraEnvironmentVars.WEED_MYSQL_CONNECTION_MAX_OPEN"?: string;
  "filer.extraEnvironmentVars.WEED_MYSQL_CONNECTION_MAX_LIFETIME_SECONDS"?: string;
  "filer.extraEnvironmentVars.WEED_MYSQL_INTERPOLATEPARAMS"?: string;
  "filer.extraEnvironmentVars.WEED_LEVELDB2_ENABLED"?: string;
  "filer.extraEnvironmentVars.WEED_FILER_OPTIONS_RECURSIVE_DELETE"?: string;
  "filer.extraEnvironmentVars.WEED_FILER_BUCKETS_FOLDER"?: string;
  "filer.livenessProbe.enabled"?: string;
  "filer.livenessProbe.httpGet.path"?: string;
  "filer.livenessProbe.httpGet.scheme"?: string;
  "filer.livenessProbe.initialDelaySeconds"?: string;
  "filer.livenessProbe.periodSeconds"?: string;
  "filer.livenessProbe.successThreshold"?: string;
  "filer.livenessProbe.failureThreshold"?: string;
  "filer.livenessProbe.timeoutSeconds"?: string;
  "filer.readinessProbe.enabled"?: string;
  "filer.readinessProbe.httpGet.path"?: string;
  "filer.readinessProbe.httpGet.scheme"?: string;
  "filer.readinessProbe.initialDelaySeconds"?: string;
  "filer.readinessProbe.periodSeconds"?: string;
  "filer.readinessProbe.successThreshold"?: string;
  "filer.readinessProbe.failureThreshold"?: string;
  "filer.readinessProbe.timeoutSeconds"?: string;
  "filer.s3.enabled"?: string;
  "filer.s3.port"?: string;
  "filer.s3.httpsPort"?: string;
  "filer.s3.mqBroker"?: string;
  "filer.s3.mqBrokerPort"?: string;
  "filer.s3.domainName"?: string;
  "filer.s3.preStopSeconds"?: string;
  "filer.s3.enableAuth"?: string;
  "filer.s3.existingConfigSecret"?: string;
  "filer.s3.configReloader.enabled"?: string;
  "filer.s3.configReloader.resources"?: string;
  "filer.s3.createBucketsHook.resources"?: string;
  "filer.s3.createBucketsHook.nodeSelector"?: string;
  "filer.s3.createBucketsHook.tolerations"?: string;
  "filer.s3.createBucketsHook.affinity"?: string;
  "s3.enabled"?: string;
  "s3.imageOverride"?: string;
  "s3.restartPolicy"?: string;
  "s3.replicas"?: string;
  "s3.terminationGracePeriodSeconds"?: string;
  "s3.preStopSeconds"?: string;
  "s3.bindAddress"?: string;
  "s3.port"?: string;
  "s3.httpsPort"?: string;
  "s3.tlsSecret"?: string;
  "s3.metricsPort"?: string;
  "s3.icebergPort"?: string;
  "s3.lancePort"?: string;
  "s3.mqBroker"?: string;
  "s3.mqBrokerPort"?: string;
  "s3.loggingOverrideLevel"?: string;
  "s3.enableAuth"?: string;
  "s3.existingConfigSecret"?: string;
  "s3.configReloader.enabled"?: string;
  "s3.configReloader.resources"?: string;
  "s3.domainName"?: string;
  "s3.sidecars"?: string;
  "s3.initContainers"?: string;
  "s3.extraVolumes"?: string;
  "s3.extraVolumeMounts"?: string;
  "s3.shareProcessNamespace"?: string;
  "s3.resources"?: string;
  "s3.tolerations"?: string;
  "s3.nodeSelector"?: string;
  "s3.priorityClassName"?: string;
  "s3.schedulerName"?: string;
  "s3.serviceAccountName"?: string;
  "s3.logs.type"?: string;
  "s3.logs.size"?: string;
  "s3.logs.storageClass"?: string;
  "s3.logs.hostPathPrefix"?: string;
  "s3.extraEnvironmentVars"?: string;
  "s3.extraArgs"?: string;
  "s3.livenessProbe.enabled"?: string;
  "s3.livenessProbe.httpGet.path"?: string;
  "s3.livenessProbe.httpGet.scheme"?: string;
  "s3.livenessProbe.initialDelaySeconds"?: string;
  "s3.livenessProbe.periodSeconds"?: string;
  "s3.livenessProbe.successThreshold"?: string;
  "s3.livenessProbe.failureThreshold"?: string;
  "s3.livenessProbe.timeoutSeconds"?: string;
  "s3.readinessProbe.enabled"?: string;
  "s3.readinessProbe.httpGet.path"?: string;
  "s3.readinessProbe.httpGet.scheme"?: string;
  "s3.readinessProbe.initialDelaySeconds"?: string;
  "s3.readinessProbe.periodSeconds"?: string;
  "s3.readinessProbe.successThreshold"?: string;
  "s3.readinessProbe.failureThreshold"?: string;
  "s3.readinessProbe.timeoutSeconds"?: string;
  "s3.createBucketsHook.resources"?: string;
  "s3.createBucketsHook.nodeSelector"?: string;
  "s3.createBucketsHook.tolerations"?: string;
  "s3.createBucketsHook.affinity"?: string;
  "s3.ingress.enabled"?: string;
  "s3.ingress.className"?: string;
  "s3.ingress.host"?: string;
  "s3.ingress.path"?: string;
  "s3.ingress.pathType"?: string;
  "s3.ingress.tls"?: string;
  "s3.httpRoute.enabled"?: string;
  "s3.httpRoute.parentRefs"?: string;
  "s3.httpRoute.hostnames"?: string;
  "s3.httpRoute.rules"?: string;
  "s3.service.type"?: string;
  "s3.service.loadBalancerClass"?: string;
  "s3.service.loadBalancerIP"?: string;
  "s3.service.loadBalancerSourceRanges"?: string;
  "s3.service.nodePorts.http"?: string;
  "s3.service.nodePorts.https"?: string;
  "s3.service.nodePorts.iceberg"?: string;
  "s3.service.nodePorts.lance"?: string;
  "s3.service.nodePorts.metrics"?: string;
  "s3.icebergIngress.enabled"?: string;
  "s3.icebergIngress.className"?: string;
  "s3.icebergIngress.host"?: string;
  "s3.icebergIngress.path"?: string;
  "s3.icebergIngress.pathType"?: string;
  "s3.icebergIngress.tls"?: string;
  "s3.lanceIngress.enabled"?: string;
  "s3.lanceIngress.className"?: string;
  "s3.lanceIngress.host"?: string;
  "s3.lanceIngress.path"?: string;
  "s3.lanceIngress.pathType"?: string;
  "s3.lanceIngress.tls"?: string;
  "sftp.enabled"?: string;
  "sftp.imageOverride"?: string;
  "sftp.restartPolicy"?: string;
  "sftp.replicas"?: string;
  "sftp.bindAddress"?: string;
  "sftp.port"?: string;
  "sftp.metricsPort"?: string;
  "sftp.metricsIp"?: string;
  "sftp.loggingOverrideLevel"?: string;
  "sftp.sshPrivateKey"?: string;
  "sftp.hostKeysFolder"?: string;
  "sftp.authMethods"?: string;
  "sftp.maxAuthTries"?: string;
  "sftp.bannerMessage"?: string;
  "sftp.loginGraceTime"?: string;
  "sftp.clientAliveInterval"?: string;
  "sftp.clientAliveCountMax"?: string;
  "sftp.dataCenter"?: string;
  "sftp.localSocket"?: string;
  "sftp.enableAuth"?: string;
  "sftp.existingConfigSecret"?: string;
  "sftp.existingSshConfigSecret"?: string;
  "sftp.trustedUserCAKeys"?: string;
  "sftp.existingCAKeysSecret"?: string;
  "sftp.sidecars"?: string;
  "sftp.initContainers"?: string;
  "sftp.extraVolumes"?: string;
  "sftp.extraVolumeMounts"?: string;
  "sftp.resources"?: string;
  "sftp.tolerations"?: string;
  "sftp.nodeSelector"?: string;
  "sftp.priorityClassName"?: string;
  "sftp.schedulerName"?: string;
  "sftp.serviceAccountName"?: string;
  "sftp.logs.type"?: string;
  "sftp.logs.hostPathPrefix"?: string;
  "sftp.livenessProbe.enabled"?: string;
  "sftp.livenessProbe.initialDelaySeconds"?: string;
  "sftp.livenessProbe.periodSeconds"?: string;
  "sftp.livenessProbe.successThreshold"?: string;
  "sftp.livenessProbe.failureThreshold"?: string;
  "sftp.livenessProbe.timeoutSeconds"?: string;
  "sftp.readinessProbe.enabled"?: string;
  "sftp.readinessProbe.initialDelaySeconds"?: string;
  "sftp.readinessProbe.periodSeconds"?: string;
  "sftp.readinessProbe.successThreshold"?: string;
  "sftp.readinessProbe.failureThreshold"?: string;
  "sftp.readinessProbe.timeoutSeconds"?: string;
  "sftp.service.type"?: string;
  "sftp.service.loadBalancerClass"?: string;
  "sftp.service.loadBalancerIP"?: string;
  "sftp.service.loadBalancerSourceRanges"?: string;
  "sftp.service.nodePorts.sftp"?: string;
  "sftp.service.nodePorts.metrics"?: string;
  "admin.enabled"?: string;
  "admin.imageOverride"?: string;
  "admin.restartPolicy"?: string;
  "admin.replicas"?: string;
  "admin.port"?: string;
  "admin.grpcPort"?: string;
  "admin.legacyPort"?: string;
  "admin.ip"?: string;
  "admin.loggingOverrideLevel"?: string;
  "admin.allowInsecureBind"?: string;
  "admin.secret.existingSecret"?: string;
  "admin.secret.userKey"?: string;
  "admin.secret.pwKey"?: string;
  "admin.secret.adminUser"?: string;
  "admin.secret.adminPassword"?: string;
  "admin.dataDir"?: string;
  "admin.masters"?: string;
  "admin.urlPrefix"?: string;
  "admin.extraArgs"?: string;
  "admin.data.type"?: string;
  "admin.data.size"?: string;
  "admin.data.storageClass"?: string;
  "admin.data.volumeAttributesClassName"?: string;
  "admin.data.hostPathPrefix"?: string;
  "admin.data.claimName"?: string;
  "admin.logs.type"?: string;
  "admin.logs.size"?: string;
  "admin.logs.storageClass"?: string;
  "admin.logs.volumeAttributesClassName"?: string;
  "admin.logs.hostPathPrefix"?: string;
  "admin.logs.claimName"?: string;
  "admin.sidecars"?: string;
  "admin.initContainers"?: string;
  "admin.extraVolumes"?: string;
  "admin.extraVolumeMounts"?: string;
  "admin.podManagementPolicy"?: string;
  "admin.affinity"?: string;
  "admin.topologySpreadConstraints"?: string;
  "admin.resources"?: string;
  "admin.tolerations"?: string;
  "admin.nodeSelector"?: string;
  "admin.priorityClassName"?: string;
  "admin.schedulerName"?: string;
  "admin.serviceAccountName"?: string;
  "admin.livenessProbe.enabled"?: string;
  "admin.livenessProbe.httpGet.path"?: string;
  "admin.livenessProbe.httpGet.scheme"?: string;
  "admin.livenessProbe.initialDelaySeconds"?: string;
  "admin.livenessProbe.periodSeconds"?: string;
  "admin.livenessProbe.successThreshold"?: string;
  "admin.livenessProbe.failureThreshold"?: string;
  "admin.livenessProbe.timeoutSeconds"?: string;
  "admin.readinessProbe.enabled"?: string;
  "admin.readinessProbe.httpGet.path"?: string;
  "admin.readinessProbe.httpGet.scheme"?: string;
  "admin.readinessProbe.initialDelaySeconds"?: string;
  "admin.readinessProbe.periodSeconds"?: string;
  "admin.readinessProbe.successThreshold"?: string;
  "admin.readinessProbe.failureThreshold"?: string;
  "admin.readinessProbe.timeoutSeconds"?: string;
  "admin.ingress.enabled"?: string;
  "admin.ingress.className"?: string;
  "admin.ingress.host"?: string;
  "admin.ingress.path"?: string;
  "admin.ingress.pathType"?: string;
  "admin.ingress.tls"?: string;
  "admin.httpRoute.enabled"?: string;
  "admin.httpRoute.parentRefs"?: string;
  "admin.httpRoute.hostnames"?: string;
  "admin.httpRoute.rules"?: string;
  "admin.service.type"?: string;
  "admin.service.loadBalancerClass"?: string;
  "admin.service.loadBalancerIP"?: string;
  "admin.service.loadBalancerSourceRanges"?: string;
  "admin.service.nodePorts.http"?: string;
  "admin.service.nodePorts.grpc"?: string;
  "vector.enabled"?: string;
  "vector.imageOverride"?: string;
  "vector.replicas"?: string;
  "vector.port"?: string;
  "vector.metricsPort"?: string;
  "vector.masters"?: string;
  "vector.extraArgs"?: string;
  "vector.nodeSelector"?: string;
  "vector.tolerations"?: string;
  "vector.affinity"?: string;
  "vector.resources"?: string;
  "vector.containerSecurityContext.allowPrivilegeEscalation"?: string;
  "vector.containerSecurityContext.capabilities.drop"?: string;
  "vector.createBuckets"?: string;
  "vector.bucketHook.podSecurityContext.seccompProfile.type"?: string;
  "vector.bucketHook.containerSecurityContext.allowPrivilegeEscalation"?: string;
  "vector.bucketHook.containerSecurityContext.readOnlyRootFilesystem"?: string;
  "vector.bucketHook.containerSecurityContext.capabilities.drop"?: string;
  "vector.bucketHook.image"?: string;
  "vector.bucketHook.endpoint"?: string;
  "vector.bucketHook.region"?: string;
  "vector.bucketHook.credentialsSecret"?: string;
  "vector.bucketHook.accessKeyKey"?: string;
  "vector.bucketHook.secretKeyKey"?: string;
  "vector.bucketHook.sessionTokenKey"?: string;
  "vector.bucketHook.caBundleSecret"?: string;
  "vector.bucketHook.caBundleKey"?: string;
  "vector.bucketHook.resources"?: string;
  "worker.enabled"?: string;
  "worker.imageOverride"?: string;
  "worker.restartPolicy"?: string;
  "worker.replicas"?: string;
  "worker.loggingOverrideLevel"?: string;
  "worker.metricsPort"?: string;
  "worker.metricsIp"?: string;
  "worker.lanceMetricsPort"?: string;
  "worker.adminServer"?: string;
  "worker.jobType"?: string;
  "worker.maxDetect"?: string;
  "worker.maxExecute"?: string;
  "worker.workingDir"?: string;
  "worker.extraArgs"?: string;
  "worker.data.type"?: string;
  "worker.data.hostPathPrefix"?: string;
  "worker.data.claimName"?: string;
  "worker.logs.type"?: string;
  "worker.logs.hostPathPrefix"?: string;
  "worker.logs.claimName"?: string;
  "worker.sidecars"?: string;
  "worker.initContainers"?: string;
  "worker.extraVolumes"?: string;
  "worker.extraVolumeMounts"?: string;
  "worker.affinity"?: string;
  "worker.topologySpreadConstraints"?: string;
  "worker.resources"?: string;
  "worker.tolerations"?: string;
  "worker.nodeSelector"?: string;
  "worker.priorityClassName"?: string;
  "worker.schedulerName"?: string;
  "worker.serviceAccountName"?: string;
  "worker.livenessProbe.enabled"?: string;
  "worker.livenessProbe.httpGet.path"?: string;
  "worker.livenessProbe.httpGet.port"?: string;
  "worker.livenessProbe.initialDelaySeconds"?: string;
  "worker.livenessProbe.periodSeconds"?: string;
  "worker.livenessProbe.successThreshold"?: string;
  "worker.livenessProbe.failureThreshold"?: string;
  "worker.livenessProbe.timeoutSeconds"?: string;
  "worker.readinessProbe.enabled"?: string;
  "worker.readinessProbe.httpGet.path"?: string;
  "worker.readinessProbe.httpGet.port"?: string;
  "worker.readinessProbe.initialDelaySeconds"?: string;
  "worker.readinessProbe.periodSeconds"?: string;
  "worker.readinessProbe.successThreshold"?: string;
  "worker.readinessProbe.failureThreshold"?: string;
  "worker.readinessProbe.timeoutSeconds"?: string;
  "allInOne.enabled"?: string;
  "allInOne.imageOverride"?: string;
  "allInOne.restartPolicy"?: string;
  "allInOne.replicas"?: string;
  "allInOne.idleTimeout"?: string;
  "allInOne.dataCenter"?: string;
  "allInOne.rack"?: string;
  "allInOne.whiteList"?: string;
  "allInOne.disableHttp"?: string;
  "allInOne.metricsPort"?: string;
  "allInOne.metricsIp"?: string;
  "allInOne.loggingOverrideLevel"?: string;
  "allInOne.extraArgs"?: string;
  "allInOne.updateStrategy.type"?: string;
  "allInOne.s3.enabled"?: string;
  "allInOne.s3.port"?: string;
  "allInOne.s3.httpsPort"?: string;
  "allInOne.s3.mqBroker"?: string;
  "allInOne.s3.mqBrokerPort"?: string;
  "allInOne.s3.domainName"?: string;
  "allInOne.s3.enableAuth"?: string;
  "allInOne.s3.existingConfigSecret"?: string;
  "allInOne.s3.auditLogConfig"?: string;
  "allInOne.s3.preStopSeconds"?: string;
  "allInOne.s3.trafficDistribution"?: string;
  "allInOne.s3.createBucketsHook.resources"?: string;
  "allInOne.s3.createBucketsHook.nodeSelector"?: string;
  "allInOne.s3.createBucketsHook.tolerations"?: string;
  "allInOne.s3.createBucketsHook.affinity"?: string;
  "allInOne.sftp.enabled"?: string;
  "allInOne.sftp.port"?: string;
  "allInOne.sftp.sshPrivateKey"?: string;
  "allInOne.sftp.hostKeysFolder"?: string;
  "allInOne.sftp.authMethods"?: string;
  "allInOne.sftp.maxAuthTries"?: string;
  "allInOne.sftp.bannerMessage"?: string;
  "allInOne.sftp.loginGraceTime"?: string;
  "allInOne.sftp.clientAliveInterval"?: string;
  "allInOne.sftp.clientAliveCountMax"?: string;
  "allInOne.sftp.enableAuth"?: string;
  "allInOne.sftp.existingConfigSecret"?: string;
  "allInOne.sftp.existingSshConfigSecret"?: string;
  "allInOne.sftp.trustedUserCAKeys"?: string;
  "allInOne.sftp.existingCAKeysSecret"?: string;
  "allInOne.service.type"?: string;
  "allInOne.service.internalTrafficPolicy"?: string;
  "allInOne.service.loadBalancerClass"?: string;
  "allInOne.service.loadBalancerIP"?: string;
  "allInOne.service.loadBalancerSourceRanges"?: string;
  "allInOne.service.nodePorts.master"?: string;
  "allInOne.service.nodePorts.masterGrpc"?: string;
  "allInOne.service.nodePorts.volume"?: string;
  "allInOne.service.nodePorts.volumeGrpc"?: string;
  "allInOne.service.nodePorts.filer"?: string;
  "allInOne.service.nodePorts.filerGrpc"?: string;
  "allInOne.service.nodePorts.s3"?: string;
  "allInOne.service.nodePorts.s3Https"?: string;
  "allInOne.service.nodePorts.sftp"?: string;
  "allInOne.service.nodePorts.metrics"?: string;
  "allInOne.data.type"?: string;
  "allInOne.data.hostPathPrefix"?: string;
  "allInOne.data.claimName"?: string;
  "allInOne.data.size"?: string;
  "allInOne.data.storageClass"?: string;
  "allInOne.data.volumeAttributesClassName"?: string;
  "allInOne.data.accessModes"?: string;
  "allInOne.readinessProbe.enabled"?: string;
  "allInOne.readinessProbe.httpGet.path"?: string;
  "allInOne.readinessProbe.httpGet.port"?: string;
  "allInOne.readinessProbe.httpGet.scheme"?: string;
  "allInOne.readinessProbe.initialDelaySeconds"?: string;
  "allInOne.readinessProbe.periodSeconds"?: string;
  "allInOne.readinessProbe.successThreshold"?: string;
  "allInOne.readinessProbe.failureThreshold"?: string;
  "allInOne.readinessProbe.timeoutSeconds"?: string;
  "allInOne.livenessProbe.enabled"?: string;
  "allInOne.livenessProbe.httpGet.path"?: string;
  "allInOne.livenessProbe.httpGet.port"?: string;
  "allInOne.livenessProbe.httpGet.scheme"?: string;
  "allInOne.livenessProbe.initialDelaySeconds"?: string;
  "allInOne.livenessProbe.periodSeconds"?: string;
  "allInOne.livenessProbe.successThreshold"?: string;
  "allInOne.livenessProbe.failureThreshold"?: string;
  "allInOne.livenessProbe.timeoutSeconds"?: string;
  "allInOne.extraVolumeMounts"?: string;
  "allInOne.extraVolumes"?: string;
  "allInOne.initContainers"?: string;
  "allInOne.sidecars"?: string;
  "allInOne.affinity"?: string;
  "allInOne.topologySpreadConstraints"?: string;
  "allInOne.tolerations"?: string;
  "allInOne.nodeSelector"?: string;
  "allInOne.priorityClassName"?: string;
  "allInOne.schedulerName"?: string;
  "allInOne.serviceAccountName"?: string;
  "allInOne.resources"?: string;
  "cosi.enabled"?: string;
  "cosi.image"?: string;
  "cosi.driverName"?: string;
  "cosi.bucketClassName"?: string;
  "cosi.endpoint"?: string;
  "cosi.region"?: string;
  "cosi.sidecar.image"?: string;
  "cosi.sidecar.resources"?: string;
  "cosi.enableAuth"?: string;
  "cosi.existingConfigSecret"?: string;
  "cosi.schedulerName"?: string;
  "cosi.extraVolumes"?: string;
  "cosi.extraVolumeMounts"?: string;
  "cosi.resources"?: string;
  "certificates.commonName"?: string;
  "certificates.dnsNames"?: string;
  "certificates.ipAddresses"?: string;
  "certificates.keyAlgorithm"?: string;
  "certificates.keySize"?: string;
  "certificates.duration"?: string;
  "certificates.renewBefore"?: string;
  "certificates.ca.duration"?: string;
  "certificates.ca.renewBefore"?: string;
  "certificates.externalCertificates.enabled"?: string;
  "networkPolicy.enabled"?: string;
  "networkPolicy.extraIngress"?: string;
  "networkPolicy.egress.enabled"?: string;
  "networkPolicy.egress.allowDNS"?: string;
  "networkPolicy.egress.dnsNamespaceSelector.matchLabels.kubernetes.io/metadata.name"?: string;
  "networkPolicy.egress.dnsPodSelector.matchLabels.k8s-app"?: string;
  "networkPolicy.egress.kubeApiServer.enabled"?: string;
  "networkPolicy.egress.kubeApiServer.cidrs"?: string;
  "networkPolicy.egress.kubeApiServer.ports"?: string;
  "networkPolicy.egress.extraEgress"?: string;
};
