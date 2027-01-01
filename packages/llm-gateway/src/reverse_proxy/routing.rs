//! Sends a request to the provider its model resolves to, and to its fallbacks when that fails.

use super::ReverseProxyState;
use super::claude_chat::{ANTHROPIC_VERSION, ClaudeRequest, translate_request};
use super::exchange::abandoned::Caller;
use super::inbound::InboundBody;
use super::upstream::{
    build_upstream_headers, build_upstream_url, resolve_upstream_key, upstream_path,
};
use crate::policy::PolicyDecision;
use crate::types::limits::SoftLimit;
use crate::types::routing::{FallbackAttempt, FallbackOutcome, FallbackReason};
use crate::types::{GatewayError, Provider, RouteTarget, VirtualKeyRecord};
use axum::http::header::ACCEPT_ENCODING;
use axum::http::{HeaderMap, HeaderName, HeaderValue};
use serde_json::Value;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// One client request, ready to be sent to any provider that can serve it.
pub(super) struct Dispatch<'a> {
    pub(super) state: &'a ReverseProxyState,
    pub(super) key: &'a VirtualKeyRecord,
    pub(super) method: reqwest::Method,
    pub(super) headers: &'a HeaderMap,
    pub(super) query: Option<&'a str>,
    pub(super) route: Provider,
    pub(super) rest: &'a str,
    /// Nobody is asked any more once they have left.
    pub(super) caller: &'a Caller,
    /// Who has the request and has not answered.
    pub(super) asked: Mutex<Option<Asked>>,
}

/// The answer to give the client, and who gave it.
pub(super) struct Served {
    pub(super) provider: Provider,
    pub(super) model: Option<String>,
    pub(super) response: reqwest::Response,
    pub(super) soft_limits: Vec<SoftLimit>,
    /// Targets passed over before this one answered.
    pub(super) fallback_count: u16,
    /// Set when Claude answered a request written for OpenAI.
    pub(super) translated: Option<ClaudeRequest>,
}

/// A provider that was sent the request.
#[derive(Clone)]
pub(super) struct Asked {
    pub(super) provider: Provider,
    pub(super) model: Option<String>,
    /// Targets passed over before this one.
    pub(super) passed_over: u16,
}

struct Prepared {
    provider: Provider,
    url: String,
    headers: HeaderMap,
    translated: Option<ClaudeRequest>,
}

/// Why a request could not be written for a provider.
enum Unprepared {
    /// It asks for something that Claude cannot do. Another provider may take it.
    Untranslatable(GatewayError),
    Failed(GatewayError),
}

impl From<GatewayError> for Unprepared {
    fn from(error: GatewayError) -> Self {
        Self::Failed(error)
    }
}

enum Answer {
    Response(reqwest::Response),
    /// The connection was never made, so nothing ran.
    Unreachable(GatewayError),
}

impl Answer {
    fn reason(&self) -> FallbackReason {
        match self {
            Self::Response(response) => FallbackReason::Status(response.status().as_u16()),
            Self::Unreachable(_) => FallbackReason::Unreachable,
        }
    }

    fn into_result(self) -> Result<reqwest::Response, GatewayError> {
        match self {
            Self::Response(response) => Ok(response),
            Self::Unreachable(error) => Err(error),
        }
    }
}

enum FallbackResult {
    Served(Box<Served>),
    /// Try the next target.
    Skipped(FallbackOutcome),
    /// The provider may have run the request, so nobody else may.
    Stopped(GatewayError),
}

impl Dispatch<'_> {
    /// Who may have run the request, and may charge for it, without having answered.
    pub(super) fn unanswered(&self) -> Option<Asked> {
        self.asked().clone()
    }

    fn asked(&self) -> MutexGuard<'_, Option<Asked>> {
        self.asked.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) async fn send(
        &self,
        decision: &PolicyDecision,
        inbound: &mut InboundBody,
    ) -> Result<Served, GatewayError> {
        let model = decision.model.as_deref();
        let renamed = model.filter(|_| decision.alias_applied.is_some());
        let is_only = decision.fallbacks.is_empty();
        let primary = match self.prepare(decision.provider, renamed, is_only, inbound) {
            Ok(primary) => primary,
            Err(Unprepared::Failed(error)) => return Err(error),
            Err(Unprepared::Untranslatable(error)) => {
                let reason = FallbackReason::Unsupported;
                let served = self.try_fallbacks(reason, decision, inbound).await?;
                return served.ok_or(error);
            }
        };
        let allowed = decision.fallbacks.is_empty()
            || model.is_none_or(|model| {
                self.state.breaker.allows(&RouteTarget {
                    provider: decision.provider,
                    model: model.to_owned(),
                })
            });
        let failed = if allowed {
            let answer = self.ask(&primary, model, renamed, 0, inbound).await?;
            let retry = match &answer {
                Answer::Unreachable(_) => true,
                Answer::Response(response) => decision
                    .retry_on_statuses
                    .contains(&response.status().as_u16()),
            };
            if !retry || decision.fallbacks.is_empty() {
                return Ok(primary_answer(decision, primary, answer.into_result()?));
            }
            Some(answer)
        } else {
            None
        };

        let reason = failed
            .as_ref()
            .map_or(FallbackReason::CircuitOpen, Answer::reason);
        if let Some(served) = self.try_fallbacks(reason, decision, inbound).await? {
            return Ok(served);
        }

        // Nobody else could answer. The first failure is the one that explains the request.
        let answer = match failed {
            Some(answer) => {
                if let Some(model) = renamed {
                    inbound.rename_model(model);
                }
                answer
            }
            None => self.ask(&primary, model, renamed, 0, inbound).await?,
        };
        Ok(primary_answer(decision, primary, answer.into_result()?))
    }

    /// Ask each fallback in turn. `None` means that none of them could answer.
    async fn try_fallbacks(
        &self,
        mut reason: FallbackReason,
        decision: &PolicyDecision,
        inbound: &mut InboundBody,
    ) -> Result<Option<Served>, GatewayError> {
        let mut from = decision.provider;
        for (passed_over, target) in (1..).zip(&decision.fallbacks) {
            if self.caller.has_left() {
                break;
            }
            let result = self.fall_back(target, passed_over, decision, inbound).await;
            let outcome = match &result {
                FallbackResult::Served(_) => FallbackOutcome::Served,
                FallbackResult::Skipped(outcome) => *outcome,
                FallbackResult::Stopped(_) => FallbackOutcome::Failed(FallbackReason::Interrupted),
            };
            self.state
                .telemetry
                .record_fallback_attempt(FallbackAttempt {
                    from,
                    to: target.provider,
                    reason,
                    outcome,
                });
            match result {
                FallbackResult::Served(served) => return Ok(Some(*served)),
                FallbackResult::Stopped(error) => return Err(error),
                FallbackResult::Skipped(FallbackOutcome::Failed(next)) => {
                    from = target.provider;
                    reason = next;
                }
                FallbackResult::Skipped(_) => {}
            }
        }
        Ok(None)
    }

    async fn fall_back(
        &self,
        target: &RouteTarget,
        passed_over: u16,
        decision: &PolicyDecision,
        inbound: &mut InboundBody,
    ) -> FallbackResult {
        let provider = target.provider;
        if provider != decision.provider && inbound.uses_stored_state() {
            return FallbackResult::Skipped(FallbackOutcome::Unsupported);
        }
        let Ok(prepared) = self.prepare(provider, Some(&target.model), false, inbound) else {
            return FallbackResult::Skipped(FallbackOutcome::Unsupported);
        };
        let soft_limits = match self.state.policy.evaluate_fallback(self.key, target).await {
            Ok(soft_limits) => soft_limits,
            Err(refused) => {
                tracing::warn!(
                    key = %self.key.name,
                    model = %target.model,
                    error = %refused.error,
                    "policy refused a fallback"
                );
                return FallbackResult::Skipped(FallbackOutcome::Denied);
            }
        };
        if !self.state.breaker.allows(target) {
            return FallbackResult::Skipped(FallbackOutcome::CircuitOpen);
        }
        let response = match self
            .ask(
                &prepared,
                Some(&target.model),
                Some(&target.model),
                passed_over,
                inbound,
            )
            .await
        {
            Ok(Answer::Response(response)) => response,
            Ok(Answer::Unreachable(_)) => {
                return FallbackResult::Skipped(FallbackOutcome::Failed(
                    FallbackReason::Unreachable,
                ));
            }
            Err(error) => return FallbackResult::Stopped(error),
        };
        let status = response.status();
        let code = status.as_u16();
        // A refusal means this provider cannot take the request, for example a parameter it lacks.
        let refused = status.is_client_error() && code != 408;
        if refused || decision.retry_on_statuses.contains(&code) {
            return FallbackResult::Skipped(FallbackOutcome::Failed(FallbackReason::Status(code)));
        }
        FallbackResult::Served(Box::new(Served {
            provider,
            model: Some(target.model.clone()),
            response,
            soft_limits,
            fallback_count: passed_over,
            translated: prepared.translated,
        }))
    }

    /// Without fallbacks nobody else needs the request as it was written, so a translated one
    /// takes its place instead of being held beside it.
    fn prepare(
        &self,
        provider: Provider,
        model: Option<&str>,
        is_only: bool,
        inbound: &mut InboundBody,
    ) -> Result<Prepared, Unprepared> {
        let path = upstream_path(self.route, self.rest, provider, model)?;
        let credential = resolve_upstream_key(&self.state.config, provider)?;
        let mut headers =
            build_upstream_headers(self.headers, self.route, provider, &path, credential);
        let translated = if provider == Provider::Anthropic && self.route != provider {
            // The answer is read here, so it must not be compressed for the client.
            headers.remove(ACCEPT_ENCODING);
            headers.insert(
                HeaderName::from_static("anthropic-version"),
                HeaderValue::from_static(ANTHROPIC_VERSION),
            );
            let body = if is_only {
                inbound.replace_json(Value::Null)
            } else {
                inbound.json().cloned()
            };
            let mut request = translate_request(body.unwrap_or_default(), model)
                .map_err(Unprepared::Untranslatable)?;
            if is_only {
                inbound.replace_json(std::mem::take(&mut request.body));
            }
            Some(request)
        } else {
            None
        };
        Ok(Prepared {
            provider,
            url: build_upstream_url(&self.state.config, self.route, provider, &path, self.query)?,
            headers,
            translated,
        })
    }

    /// Send the request once, to run `model`. An error means the provider may have run it.
    async fn ask(
        &self,
        to: &Prepared,
        model: Option<&str>,
        renamed: Option<&str>,
        passed_over: u16,
        inbound: &mut InboundBody,
    ) -> Result<Answer, GatewayError> {
        if self.caller.has_left() {
            return Err(GatewayError::Upstream(
                "the caller left before a provider was asked".to_owned(),
            ));
        }
        // A translated request names its model already.
        if let Some(model) = renamed.filter(|_| to.translated.is_none()) {
            inbound.rename_model(model);
        }
        let watch = model.map(|model| {
            self.state.breaker.watch(RouteTarget {
                provider: to.provider,
                model: model.to_owned(),
            })
        });
        let body = to.translated.as_ref().map_or_else(
            || inbound.bytes(),
            |request| {
                let own = Some(&request.body).filter(|body| !body.is_null());
                own.or_else(|| inbound.json())
                    .map(Value::to_string)
                    .unwrap_or_default()
                    .into()
            },
        );
        *self.asked() = Some(Asked {
            provider: to.provider,
            model: model.map(str::to_owned),
            passed_over,
        });
        let sending = self
            .state
            .http_client
            .request(self.method.clone(), &to.url)
            .headers(to.headers.clone())
            .body(body)
            .send();
        let sent = match watch {
            Some(watch) => watch.follow(sending, self.caller).await,
            None => sending.await,
        };
        if sent
            .as_ref()
            .map_or_else(reqwest::Error::is_connect, |_| true)
        {
            *self.asked() = None;
        }
        match sent {
            Ok(response) => Ok(Answer::Response(response)),
            Err(err) => {
                let unreachable = err.is_connect();
                let error = GatewayError::Upstream(format!(
                    "upstream {} request failed: {err}",
                    to.provider.as_str()
                ));
                if unreachable {
                    Ok(Answer::Unreachable(error))
                } else {
                    Err(error)
                }
            }
        }
    }
}

fn primary_answer(
    decision: &PolicyDecision,
    primary: Prepared,
    response: reqwest::Response,
) -> Served {
    Served {
        provider: decision.provider,
        model: decision.model.clone(),
        response,
        soft_limits: decision.soft_limits_exceeded.clone(),
        fallback_count: 0,
        translated: primary.translated,
    }
}
