// Generated TypeScript types for trust-manager Helm chart

export type TrustmanagerHelmValuesGlobal = {
  /**
   * @default {"create":true,"aggregateClusterRoles":true}
   */
  rbac?: TrustmanagerHelmValuesGlobalRbac;
};

export type TrustmanagerHelmValuesGlobalRbac = {
  /**
   * Create required ClusterRoles, Roles, ClusterRoleBindings and RoleBindings for trust-manager.
   *
   * @default true
   */
  create?: boolean;
  /**
   * Aggregate read access to Bundles into the "cluster-reader" ClusterRole, mirroring how cert-manager aggregates its cluster-scoped ClusterIssuers. Bundle is a cluster-scoped resource, so this only takes effect for subjects bound via a ClusterRoleBinding.
   * For more information, see [User-facing roles](https://kubernetes.io/docs/reference/access-authn-authz/rbac/#user-facing-roles).
   *
   * @default true
   */
  aggregateClusterRoles?: boolean;
};

export type TrustmanagerHelmValuesCrds = {
  /**
   * This option decides if the CRDs should be installed
   * as part of the Helm installation.
   *
   * @default true
   */
  enabled?: boolean;
  /**
   * This option makes it so that the "helm.sh/resource-policy": keep
   * annotation is added to the CRD. This will prevent Helm from uninstalling
   * the CRD when the Helm release is uninstalled.
   * WARNING: when the CRDs are removed, all cert-manager custom resources
   * (Certificates, Issuers, ...) will be removed too by the garbage collector.
   *
   * @default true
   */
  keep?: boolean;
};

export type TrustmanagerHelmValuesImage = {
  /**
   * If set, this value is *prepended* to the image repository that the chart would otherwise render.
   * This applies both when `image.repository` is set and when the repository is computed from
   * `imageRegistry` + `imageNamespace` + `image.name`.
   * This can produce "double registry" style references such as
   * `legacy.example.io/quay.io/jetstack/...`. Prefer using the global
   * `imageRegistry`/`imageNamespace` values.
   * +docs:property
   * Full repository override (takes precedence over `imageRegistry`, `imageNamespace`,
   * and `image.name`).
   *
   * @default ""
   */
  repository?: string;
  /**
   * The image name for trust-manager.
   * This is used (together with `imageRegistry` and `imageNamespace`) to construct the full
   * image reference.
   * +docs:property
   *
   * @default "trust-manager"
   */
  name?: string;
  /**
   * Override the image tag to deploy by setting this variable.
   * If no value is set, the chart's appVersion is used.
   * +docs:property
   * Target image digest. Override any tag, if set.
   * For example:
   * digest: sha256:0e072dddd1f7f8fc8909a2ca6f65e76c5f0d2fcfb8be47935ae3457e8bbceb20
   * +docs:property
   * digest: sha256:...
   * Kubernetes imagePullPolicy on Deployment.
   *
   * @default "IfNotPresent"
   */
  pullPolicy?: string;
};

export type TrustmanagerHelmValuesDefaultPackage = {
  /**
   * Whether to load the default trust package during pod initialization, and include it in main container args. This container enables the 'useDefaultCAs' source on Bundles.
   *
   * @default true
   */
  enabled?: boolean;
  /**
   * Kubernetes container resources (standard ResourceRequirements: arbitrary resource names, string or numeric quantities)
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * Security Context to be set on the trust-manager default package init container. For more information, see [Configure a Security Context for a Pod or Container](https://kubernetes.io/docs/tasks/configure-pod-container/security-context/).
   * +docs:property
   *
   * @default {...} (5 keys)
   */
  securityContext?: TrustmanagerHelmValuesDefaultPackageSecurityContext;
};

export type TrustmanagerHelmValuesDefaultPackageSecurityContext = {
  /**
   * @default false
   */
  allowPrivilegeEscalation?: boolean;
  /**
   * @default {"drop":["ALL"]}
   */
  capabilities?: TrustmanagerHelmValuesDefaultPackageSecurityContextCapabilities;
  /**
   * @default true
   */
  readOnlyRootFilesystem?: boolean;
  /**
   * @default true
   */
  runAsNonRoot?: boolean;
  /**
   * @default {"type":"RuntimeDefault"}
   */
  seccompProfile?: TrustmanagerHelmValuesDefaultPackageSecurityContextSeccompProfile;
};

export type TrustmanagerHelmValuesDefaultPackageSecurityContextCapabilities = {
  drop?: string[];
};

export type TrustmanagerHelmValuesDefaultPackageSecurityContextSeccompProfile =
  {
    /**
     * @default "RuntimeDefault"
     */
    type?: string;
  };

export type TrustmanagerHelmValuesDefaultPackageImage = {
  /**
   * If set, this value is *prepended* to the image repository that the chart would otherwise render.
   * This applies both when `image.repository` is set and when the repository is computed from
   * `imageRegistry` + `imageNamespace` + `image.name`.
   * This can produce "double registry" style references such as
   * `legacy.example.io/quay.io/jetstack/...`. Prefer using the global
   * `imageRegistry`/`imageNamespace` values.
   * +docs:property
   * Full repository override (takes precedence over `imageRegistry`, `imageNamespace`,
   * and `image.name`).
   *
   * @default ""
   */
  repository?: string;
  /**
   * The image name for trust-manager.
   * This is used (together with `imageRegistry` and `imageNamespace`) to construct the full
   * image reference.
   * +docs:property
   *
   * @default "trust-pkg-debian-trixie"
   */
  name?: string;
  /**
   * +docs:hidden
   *
   * @default ":20250419-deb13u1.1"
   */
  _defaultReference?: string;
  /**
   * imagePullPolicy for the default package image.
   *
   * @default "IfNotPresent"
   */
  pullPolicy?: string;
};

export type TrustmanagerHelmValuesServiceAccount = {
  /**
   * Specifies whether a service account should be created.
   *
   * @default true
   */
  create?: boolean;
  /**
   * The name of the service account to use.
   * If not set and create is true, a name is generated using the fullname template.
   * +docs:property
   * Automount API credentials for a Service Account.
   * +docs:property
   *
   * @default true
   */
  automountServiceAccountToken?: boolean;
};

export type TrustmanagerHelmValuesSecretTargets = {
  /**
   * If set to true, enable writing trust bundles to Kubernetes Secrets as a target.
   * Enabling this alone changes no RBAC: the Secret rules are emitted only once authorizedSecrets or
   * authorizedSecretsAll is configured. Once one of them is, trust-manager is granted read access to
   * all Secrets in scope: cluster-wide by default, or — when app.targetNamespaces is set — only in those
   * namespaces plus the trust namespace.
   *
   * @default false
   */
  enabled?: boolean;
  /**
   * If set to true, grant read/write permission to all secrets across the cluster. Use with caution!
   * If set, ignores the authorizedSecrets list.
   *
   * @default false
   */
  authorizedSecretsAll?: boolean;
  authorizedSecrets?: unknown[];
};

export type TrustmanagerHelmValuesPodSecurityContext = object;

export type TrustmanagerHelmValuesFilterExpiredCertificates = {
  /**
   * Whether to filter expired certificates from the trust bundle.
   *
   * @default false
   */
  enabled?: boolean;
};

export type TrustmanagerHelmValuesFilterNonCACerts = {
  /**
   * Filter non-CA certificates, only CAs are used in the resulting Bundle.
   *
   * @default false
   */
  enabled?: boolean;
};

export type TrustmanagerHelmValuesApp = {
  /**
   * Minimum TLS version supported. If omitted, the default Go minimum version will be used.
   *
   * @default ""
   */
  minTLSVersion?: string;
  /**
   * Comma-separated list of cipher suites for the webhook server. If omitted, the default Go cipher suites will be used.
   * Only affects TLS 1.2; TLS 1.3 cipher suites are not configurable in Go.
   * Acceptable names match Kubernetes component-base (same as kube-apiserver --tls-cipher-suites);
   * see [TLSCipherPossibleValues](https://pkg.go.dev/k8s.io/component-base/cli/flag#TLSCipherPossibleValues).
   * Some listed values are considered insecure — prefer [PreferredTLSCipherNames](https://pkg.go.dev/k8s.io/component-base/cli/flag#PreferredTLSCipherNames).
   *
   * @default ""
   */
  cipherSuites?: string;
  /**
   * Comma-separated list of numeric Go crypto/tls CurveID values for the webhook server (for example 23,29 for P-256 and X25519).
   * Applies to TLS 1.2 and TLS 1.3 key exchange. Unlike cipherSuites, this still takes effect when the webhook is TLS 1.3-only.
   * The order of the list is ignored. If omitted, the default Go curves will be used. See https://pkg.go.dev/crypto/tls#CurveID.
   *
   * @default ""
   */
  curvePreferences?: string;
  /**
   * The format of trust-manager logging. Accepted values are text or json.
   *
   * @default "text"
   */
  logFormat?: string;
  /**
   * The verbosity of trust-manager logging. This takes a value from 1-5, with the higher value being more verbose.
   *
   * @default 1
   */
  logLevel?: number;
  /**
   * @default {"enabled":true,"leaseDuration":"15s","renewDeadline":"10s"}
   */
  leaderElection?: TrustmanagerHelmValuesAppLeaderElection;
  /**
   * @default {"port":6060,"path":"/readyz"}
   */
  readinessProbe?: TrustmanagerHelmValuesAppReadinessProbe;
  /**
   * @default {"namespace":"cert-manager"}
   */
  trust?: TrustmanagerHelmValuesAppTrust;
  /**
   * List of target namespaces that trust-manager can write to. By default, trust-manager can write targets in any namespace.
   * +docs:property
   * Security Context to be set on the trust-manager app container. For more information, see [Configure a Security Context for a Pod or Container](https://kubernetes.io/docs/tasks/configure-pod-container/security-context/).
   * +docs:property
   *
   * @default {...} (5 keys)
   */
  securityContext?: TrustmanagerHelmValuesAppSecurityContext;
  /**
   * Pod labels to add to trust-manager pods.
   * On a key collision these win over commonLabels. The "app" label cannot be
   * overridden, because it must match the selectors that target these Pods.
   *
   * @default {}
   */
  podLabels?: TrustmanagerHelmValuesAppPodLabels;
  /**
   * Pod annotations to add to trust-manager pods.
   *
   * @default {}
   */
  podAnnotations?: TrustmanagerHelmValuesAppPodAnnotations;
  /**
   * +docs:section=Webhook
   *
   * @default {...} (6 keys)
   */
  webhook?: TrustmanagerHelmValuesAppWebhook;
  /**
   * +docs:section=Metrics
   *
   * @default {"port":9402,"service":{"enabled":true,"type":"ClusterIP","ipFamilyPolicy":"","ipFamilies":[],"servicemonitor":{"enabled":false,"prometheusInstance":"default","interval":"10s","scrapeTimeout":"5s","labels":{},"endpointAdditionalProperties":{}}}}
   */
  metrics?: TrustmanagerHelmValuesAppMetrics;
};

export type TrustmanagerHelmValuesAppLeaderElection = {
  /**
   * Whether to enable leader election for trust-manager.
   *
   * @default true
   */
  enabled?: boolean;
  /**
   * The duration that non-leader candidates will wait to force acquire leadership.
   * The default should be sufficient in a healthy cluster but can be slightly increased to prevent trust-manager from restart-looping when the API server is overloaded.
   *
   * @default "15s"
   */
  leaseDuration?: string;
  /**
   * The interval between attempts by the acting leader to renew a leadership slot before it stops leading.
   * This MUST be less than or equal to the lease duration.
   * The default should be sufficient in a healthy cluster but can be slightly increased to prevent trust-manager from restart-looping when the API server is overloaded.
   *
   * @default "10s"
   */
  renewDeadline?: string;
};

export type TrustmanagerHelmValuesAppReadinessProbe = {
  /**
   * The container port on which to expose the trust-manager HTTP readiness probe using the default network interface.
   *
   * @default 6060
   */
  port?: number;
  /**
   * The path on which to expose the trust-manager HTTP readiness probe using the default network interface.
   *
   * @default "/readyz"
   */
  path?: string;
};

export type TrustmanagerHelmValuesAppTrust = {
  /**
   * The namespace used as the trust source. Note that the namespace _must_ exist
   * before installing trust-manager.
   *
   * @default "cert-manager"
   */
  namespace?: string;
};

export type TrustmanagerHelmValuesAppSecurityContext = {
  /**
   * @default false
   */
  allowPrivilegeEscalation?: boolean;
  /**
   * @default {"drop":["ALL"]}
   */
  capabilities?: TrustmanagerHelmValuesAppSecurityContextCapabilities;
  /**
   * @default true
   */
  readOnlyRootFilesystem?: boolean;
  /**
   * @default true
   */
  runAsNonRoot?: boolean;
  /**
   * @default {"type":"RuntimeDefault"}
   */
  seccompProfile?: TrustmanagerHelmValuesAppSecurityContextSeccompProfile;
};

export type TrustmanagerHelmValuesAppSecurityContextCapabilities = {
  drop?: string[];
};

export type TrustmanagerHelmValuesAppSecurityContextSeccompProfile = {
  /**
   * @default "RuntimeDefault"
   */
  type?: string;
};

export type TrustmanagerHelmValuesAppPodLabels = object;

export type TrustmanagerHelmValuesAppPodAnnotations = object;

export type TrustmanagerHelmValuesAppWebhook = {
  /**
   * Host that the webhook listens on.
   *
   * @default "0.0.0.0"
   */
  host?: string;
  /**
   * Port that the webhook listens on.
   *
   * @default 6443
   */
  port?: number;
  /**
   * Timeout of webhook HTTP request.
   *
   * @default 5
   */
  timeoutSeconds?: number;
  /**
   * The nodePort set on the Service used by the webhook.
   * +docs:property
   *
   * @default {"type":"ClusterIP","ipFamilyPolicy":"","ipFamilies":[]}
   */
  service?: TrustmanagerHelmValuesAppWebhookService;
  /**
   * @default {"helmCert":{"enabled":false},"approverPolicy":{"enabled":false,"certManagerNamespace":"cert-manager","certManagerServiceAccount":"cert-manager"},"certificate":{"duration":"","secretTemplate":{}}}
   */
  tls?: TrustmanagerHelmValuesAppWebhookTls;
  /**
   * @default false
   */
  hostNetwork?: boolean;
};

export type TrustmanagerHelmValuesAppWebhookService = {
  /**
   * The type of Kubernetes Service used by the Webhook.
   *
   * @default "ClusterIP"
   */
  type?: string;
  /**
   * Set the ip family policy to configure dual-stack see [Configure dual-stack](https://kubernetes.io/docs/concepts/services-networking/dual-stack/#services)
   *
   * @default ""
   */
  ipFamilyPolicy?: string;
  ipFamilies?: unknown[];
};

export type TrustmanagerHelmValuesAppWebhookTls = {
  /**
   * @default {"enabled":false}
   */
  helmCert?: TrustmanagerHelmValuesAppWebhookTlsHelmCert;
  /**
   * @default {"enabled":false,"certManagerNamespace":"cert-manager","certManagerServiceAccount":"cert-manager"}
   */
  approverPolicy?: TrustmanagerHelmValuesAppWebhookTlsApproverPolicy;
  /**
   * Configure certificate duration and add labels/annotations to secrets created by Certificate resources when using cert-manager provisioned TLS certificate.
   *
   * @default {"duration":"","secretTemplate":{}}
   */
  certificate?: TrustmanagerHelmValuesAppWebhookTlsCertificate;
};

export type TrustmanagerHelmValuesAppWebhookTlsHelmCert = {
  /**
   * Whether to issue a webhook cert using Helm, which removes the need to install cert-manager.
   * Helm-issued certificates can be challenging to rotate and maintain, and the issued cert will have a duration of 10 years and be modified when trust-manager is updated.
   * It's safer and easier to rely on cert-manager for issuing the webhook cert - avoid using Helm-generated certs in production.
   *
   * @default false
   */
  enabled?: boolean;
};

export type TrustmanagerHelmValuesAppWebhookTlsApproverPolicy = {
  /**
   * Whether to create an approver-policy CertificateRequestPolicy allowing auto-approval of the trust-manager webhook certificate. If you have approver-policy installed, you almost certainly want to enable this.
   *
   * @default false
   */
  enabled?: boolean;
  /**
   * The namespace in which cert-manager was installed. Only used if `app.webhook.tls.approverPolicy.enabled` is true.
   *
   * @default "cert-manager"
   */
  certManagerNamespace?: string;
  /**
   * The name of cert-manager's Service Account. Only used if `app.webhook.tls.approverPolicy.enabled` is true.
   *
   * @default "cert-manager"
   */
  certManagerServiceAccount?: string;
};

export type TrustmanagerHelmValuesAppWebhookTlsCertificate = {
  /**
   * Certificate duration, if unset/empty the default from cert-manager will be used. Example configuration to set 1 year: duration: 8766h
   *
   * @default ""
   */
  duration?: string;
  /**
   * @default {}
   */
  secretTemplate?: TrustmanagerHelmValuesAppWebhookTlsCertificateSecretTemplate;
};

export type TrustmanagerHelmValuesAppWebhookTlsCertificateSecretTemplate =
  object;

export type TrustmanagerHelmValuesAppMetrics = {
  /**
   * The port for exposing Prometheus metrics on 0.0.0.0 on path '/metrics'.
   *
   * @default 9402
   */
  port?: number;
  /**
   * The service to expose metrics endpoint.
   *
   * @default {...} (5 keys)
   */
  service?: TrustmanagerHelmValuesAppMetricsService;
};

export type TrustmanagerHelmValuesAppMetricsService = {
  /**
   * Create a Service resource to expose the metrics endpoint.
   *
   * @default true
   */
  enabled?: boolean;
  /**
   * The Service type to expose metrics.
   *
   * @default "ClusterIP"
   */
  type?: string;
  /**
   * Set the ip family policy to configure dual-stack see [Configure dual-stack](https://kubernetes.io/docs/concepts/services-networking/dual-stack/#services)
   *
   * @default ""
   */
  ipFamilyPolicy?: string;
  ipFamilies?: unknown[];
  /**
   * The ServiceMonitor resource for this Service.
   *
   * @default {...} (6 keys)
   */
  servicemonitor?: TrustmanagerHelmValuesAppMetricsServiceServicemonitor;
};

export type TrustmanagerHelmValuesAppMetricsServiceServicemonitor = {
  /**
   * Create a Prometheus ServiceMonitor for trust-manager.
   *
   * @default false
   */
  enabled?: boolean;
  /**
   * Sets the value of the "prometheus" label on the ServiceMonitor.
   * This is used so that separate Prometheus instances can select different ServiceMonitors using labels.
   *
   * @default "default"
   */
  prometheusInstance?: string | number | boolean;
  /**
   * The interval to scrape the metrics.
   *
   * @default "10s"
   */
  interval?: string;
  /**
   * The timeout for a metrics scrape.
   *
   * @default "5s"
   */
  scrapeTimeout?: string;
  /**
   * Additional labels to add to the ServiceMonitor.
   *
   * @default {}
   */
  labels?: TrustmanagerHelmValuesAppMetricsServiceServicemonitorLabels;
  /**
   * EndpointAdditionalProperties allows setting additional properties on the
   * endpoint such as relabelings, metricRelabelings etc.
   * For example:
   * +docs:property
   *
   * @default {}
   */
  endpointAdditionalProperties?: TrustmanagerHelmValuesAppMetricsServiceServicemonitorEndpointAdditionalProperties;
};

export type TrustmanagerHelmValuesAppMetricsServiceServicemonitorLabels = {
  /**
   * This type allows arbitrary additional properties beyond those defined below.
   * This is common for config maps, custom settings, and extensible configurations.
   */
  [key: string]: unknown;
};

export type TrustmanagerHelmValuesAppMetricsServiceServicemonitorEndpointAdditionalProperties =
  {
    /**
     * This type allows arbitrary additional properties beyond those defined below.
     * This is common for config maps, custom settings, and extensible configurations.
     */
    [key: string]: unknown;
  };

export type TrustmanagerHelmValuesPodDisruptionBudget = {
  /**
   * Enable or disable the PodDisruptionBudget resource.
   * This prevents downtime during voluntary disruptions such as during a Node upgrade.
   * For example, the PodDisruptionBudget will block `kubectl drain`
   * if it is used on the Node where the only remaining trust-manager
   * Pod is currently running.
   *
   * @default false
   */
  enabled?: boolean;
};

export type TrustmanagerHelmValuesCommonLabels = object;

export type TrustmanagerHelmValuesCommonAnnotations = object;

export type TrustmanagerHelmValues = {
  /**
   * +docs:section=Global
   *
   * @default {"rbac":{"create":true,"aggregateClusterRoles":true}}
   */
  global?: TrustmanagerHelmValuesGlobal;
  /**
   * +docs:section=CRDs
   *
   * @default {"enabled":true,"keep":true}
   */
  crds?: TrustmanagerHelmValuesCrds;
  /**
   * +docs:section=Trust Manager
   * The number of replicas of trust-manager to run.
   * For example:
   * Use integer to set a fixed number of replicas
   * Use null, if you want to omit the replicas field and use the Kubernetes default value.
   * Use a string if you want to insert a variable for post-processing of the rendered template.
   * replicaCount: ${REPLICAS_OVERRIDE:=3}
   * +docs:type=number,string,null
   *
   * @default 1
   */
  replicaCount?: number;
  /**
   * The number of old ReplicaSets to retain to allow rollback.
   * This is used to control the number of old ReplicaSets that are retained to allow rollback.
   * If set to 0, no old ReplicaSets are retained.
   * +docs:type=number,null
   *
   * @default 10
   */
  revisionHistoryLimit?: number;
  /**
   * @default ""
   */
  nameOverride?: string;
  /**
   * The namespace to install trust-manager into.
   * If not set, the namespace of the release is used.
   * This is helpful when installing trust-manager as a chart dependency (sub chart).
   *
   * @default ""
   */
  namespace?: string;
  imagePullSecrets?: unknown[];
  /**
   * The container registry used for trust-manager images by default.
   * This can include path prefixes (e.g. "artifactory.example.com/docker").
   * +docs:property
   *
   * @default "quay.io"
   */
  imageRegistry?: string;
  /**
   * The repository namespace used for trust-manager images by default.
   *
   * @default "jetstack"
   */
  imageNamespace?: string;
  /**
   * @default {"repository":"","name":"trust-manager","pullPolicy":"IfNotPresent"}
   */
  image?: TrustmanagerHelmValuesImage;
  /**
   * @default {"enabled":true,"resources":{},"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]},"readOnlyRootFilesystem":true,"runAsNonRoot":true,"seccompProfile":{"type":"RuntimeDefault"}}}
   */
  defaultPackage?: TrustmanagerHelmValuesDefaultPackage;
  /**
   * @default {...} (4 keys)
   */
  defaultPackageImage?: TrustmanagerHelmValuesDefaultPackageImage;
  /**
   * Automounting API credentials for the trust-manager pod.
   * +docs:property
   *
   * @default true
   */
  automountServiceAccountToken?: boolean;
  /**
   * @default {"create":true,"automountServiceAccountToken":true}
   */
  serviceAccount?: TrustmanagerHelmValuesServiceAccount;
  volumes?: unknown[];
  volumeMounts?: unknown[];
  /**
   * @default {"enabled":false,"authorizedSecretsAll":false,"authorizedSecrets":[]}
   */
  secretTargets?: TrustmanagerHelmValuesSecretTargets;
  /**
   * Kubernetes pod resource limits for trust.
   * For example:
   */
  resources?: {
    requests?: Record<string, string | number>;
    limits?: Record<string, string | number>;
  };
  /**
   * Security Context to be set on the trust-manager Pod. For more information, see [Configure a Security Context for a Pod or Container](https://kubernetes.io/docs/tasks/configure-pod-container/security-context/).
   *
   * @default {}
   */
  podSecurityContext?: TrustmanagerHelmValuesPodSecurityContext;
  /**
   * Configure the priority class of the pod. For more information, see [PriorityClass](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/#priorityclass).
   *
   * @default ""
   */
  priorityClassName?: string;
  /**
   * Configure the nodeSelector; defaults to any Linux node (trust-manager doesn't support Windows nodes)
   * +docs:property
   */
  nodeSelector?: Record<string, string>;
  /**
   * Kubernetes Affinity. For more information, see [Affinity v1 core](https://kubernetes.io/docs/reference/generated/kubernetes-api/v1.27/#affinity-v1-core).
   * For example:
   */
  affinity?: Record<string, unknown>;
  /**
   * List of Kubernetes Tolerations, if required. For more information, see [Toleration v1 core](https://kubernetes.io/docs/reference/generated/kubernetes-api/v1.27/#toleration-v1-core).
   * For example:
   */
  tolerations?: unknown[];
  topologySpreadConstraints?: unknown[];
  /**
   * @default {"enabled":false}
   */
  filterExpiredCertificates?: TrustmanagerHelmValuesFilterExpiredCertificates;
  /**
   * @default {"enabled":false}
   */
  filterNonCACerts?: TrustmanagerHelmValuesFilterNonCACerts;
  /**
   * @default {...} (13 keys)
   */
  app?: TrustmanagerHelmValuesApp;
  /**
   * This configures the minimum available pods for disruptions. It can either be set to
   * an integer (e.g. 1) or a percentage value (e.g. 25%).
   * It cannot be used if `maxUnavailable` is set.
   * +docs:type=unknown
   * +docs:property
   * This configures the maximum unavailable pods for disruptions. It can either be set to
   * an integer (e.g. 1) or a percentage value (e.g. 25%).
   * it cannot be used if `minAvailable` is set.
   * +docs:type=unknown
   * +docs:property
   * Labels to apply to all resources.
   * On a key collision these win over the chart's own labels, except where
   * something selects on the label and overriding it would break that selection:
   * "app" on the trust-manager Pods, "app" and "app.kubernetes.io/component" on
   * the metrics Service, "prometheus" on the ServiceMonitor, and
   * "rbac.authorization.k8s.io/aggregate-to-cluster-reader" on the aggregated
   * ClusterRole. Those keep the chart's value on the resource in question, and
   * are still applied from commonLabels to every other resource.
   *
   * @default {"enabled":false}
   */
  podDisruptionBudget?: TrustmanagerHelmValuesPodDisruptionBudget;
  /**
   * Labels to apply to all resources.
   * On a key collision these win over the chart's own labels, except where
   * something selects on the label and overriding it would break that selection:
   * "app" on the trust-manager Pods, "app" and "app.kubernetes.io/component" on
   * the metrics Service, "prometheus" on the ServiceMonitor, and
   * "rbac.authorization.k8s.io/aggregate-to-cluster-reader" on the aggregated
   * ClusterRole. Those keep the chart's value on the resource in question, and
   * are still applied from commonLabels to every other resource.
   *
   * @default {}
   */
  commonLabels?: TrustmanagerHelmValuesCommonLabels;
  /**
   * Annotations to apply to all resources
   * NOTE: These annotations won't be added to the CRDs.
   *
   * @default {}
   */
  commonAnnotations?: TrustmanagerHelmValuesCommonAnnotations;
  extraObjects?: unknown[];
  /**
   * Field to optionally disable installation of the chart when wrapping it as a
   * dependency in another chart.
   * This matched the helm best practices:
   * https://helm.sh/docs/chart_best_practices/dependencies/#conditions-and-tags
   * +docs:hidden
   *
   * @default true
   */
  enabled?: boolean;
};

export type TrustmanagerHelmParameters = {
  "global.rbac.create"?: string;
  "global.rbac.aggregateClusterRoles"?: string;
  "crds.enabled"?: string;
  "crds.keep"?: string;
  replicaCount?: string;
  revisionHistoryLimit?: string;
  nameOverride?: string;
  namespace?: string;
  imagePullSecrets?: string;
  imageRegistry?: string;
  imageNamespace?: string;
  "image.repository"?: string;
  "image.name"?: string;
  "image.pullPolicy"?: string;
  "defaultPackage.enabled"?: string;
  "defaultPackage.resources"?: string;
  "defaultPackage.securityContext.allowPrivilegeEscalation"?: string;
  "defaultPackage.securityContext.capabilities.drop"?: string;
  "defaultPackage.securityContext.readOnlyRootFilesystem"?: string;
  "defaultPackage.securityContext.runAsNonRoot"?: string;
  "defaultPackage.securityContext.seccompProfile.type"?: string;
  "defaultPackageImage.repository"?: string;
  "defaultPackageImage.name"?: string;
  "defaultPackageImage._defaultReference"?: string;
  "defaultPackageImage.pullPolicy"?: string;
  automountServiceAccountToken?: string;
  "serviceAccount.create"?: string;
  "serviceAccount.automountServiceAccountToken"?: string;
  volumes?: string;
  volumeMounts?: string;
  "secretTargets.enabled"?: string;
  "secretTargets.authorizedSecretsAll"?: string;
  "secretTargets.authorizedSecrets"?: string;
  resources?: string;
  priorityClassName?: string;
  nodeSelector?: string;
  affinity?: string;
  tolerations?: string;
  topologySpreadConstraints?: string;
  "filterExpiredCertificates.enabled"?: string;
  "filterNonCACerts.enabled"?: string;
  "app.minTLSVersion"?: string;
  "app.cipherSuites"?: string;
  "app.curvePreferences"?: string;
  "app.logFormat"?: string;
  "app.logLevel"?: string;
  "app.leaderElection.enabled"?: string;
  "app.leaderElection.leaseDuration"?: string;
  "app.leaderElection.renewDeadline"?: string;
  "app.readinessProbe.port"?: string;
  "app.readinessProbe.path"?: string;
  "app.trust.namespace"?: string;
  "app.securityContext.allowPrivilegeEscalation"?: string;
  "app.securityContext.capabilities.drop"?: string;
  "app.securityContext.readOnlyRootFilesystem"?: string;
  "app.securityContext.runAsNonRoot"?: string;
  "app.securityContext.seccompProfile.type"?: string;
  "app.webhook.host"?: string;
  "app.webhook.port"?: string;
  "app.webhook.timeoutSeconds"?: string;
  "app.webhook.service.type"?: string;
  "app.webhook.service.ipFamilyPolicy"?: string;
  "app.webhook.service.ipFamilies"?: string;
  "app.webhook.tls.helmCert.enabled"?: string;
  "app.webhook.tls.approverPolicy.enabled"?: string;
  "app.webhook.tls.approverPolicy.certManagerNamespace"?: string;
  "app.webhook.tls.approverPolicy.certManagerServiceAccount"?: string;
  "app.webhook.tls.certificate.duration"?: string;
  "app.webhook.hostNetwork"?: string;
  "app.metrics.port"?: string;
  "app.metrics.service.enabled"?: string;
  "app.metrics.service.type"?: string;
  "app.metrics.service.ipFamilyPolicy"?: string;
  "app.metrics.service.ipFamilies"?: string;
  "app.metrics.service.servicemonitor.enabled"?: string;
  "app.metrics.service.servicemonitor.prometheusInstance"?: string;
  "app.metrics.service.servicemonitor.interval"?: string;
  "app.metrics.service.servicemonitor.scrapeTimeout"?: string;
  "podDisruptionBudget.enabled"?: string;
  extraObjects?: string;
  enabled?: string;
};
