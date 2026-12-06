use super::super::controls::{bind, button, column, label, row};
use super::{
    SendIntent, identify,
    session_controls::{Panel, footer_style, symbol},
};
use agent_chat_client::{ClientState, HostIdentity, Intent};
use agent_chat_protocol::{ProviderUsage, UsageStatus};
use objc2::{MainThreadMarker, MainThreadOnly, rc::Retained};
use objc2_app_kit::*;
use objc2_foundation::{NSDate, NSDateFormatter, NSDateFormatterStyle, NSString};
use std::{cell::RefCell, rc::Rc};

#[derive(PartialEq)]
struct Reading {
    scope: Option<(HostIdentity, String)>,
    usage: Option<ProviderUsage>,
    model: Option<String>,
    loading: bool,
    error: Option<String>,
    online: bool,
}
pub(super) struct Usage {
    pub(super) button: Retained<NSButton>,
    pub(super) panel: Panel,
    rows: Retained<NSStackView>,
    refresh: Retained<NSButton>,
    snapshot: RefCell<Option<Reading>>,
    send: SendIntent,
}
fn date(seconds: u64) -> String {
    NSDateFormatter::localizedStringFromDate_dateStyle_timeStyle(
        &NSDate::dateWithTimeIntervalSince1970(seconds as f64),
        NSDateFormatterStyle::MediumStyle,
        NSDateFormatterStyle::ShortStyle,
    )
    .to_string()
}
impl Usage {
    pub(super) fn new(mtm: MainThreadMarker, send: SendIntent) -> Rc<Self> {
        let anchor = NSButton::new(mtm);
        footer_style(&anchor);
        identify(&anchor, "chat.usage", "Subscription usage");
        anchor
            .setImage(symbol("gauge.with.dots.needle.33percent", "Subscription usage").as_deref());
        anchor.setImagePosition(NSCellImagePosition::ImageLeading);
        anchor.setHidden(true);
        let panel = Panel::new(mtm, 310.);
        let heading = label(mtm, "Subscription usage");
        heading.setFont(Some(
            &NSFont::boldSystemFontOfSize(NSFont::systemFontSize()),
        ));
        super::fill_width(&panel.body, &heading, 16.);
        let rows = column(mtm, 8.);
        super::fill_width(&panel.body, &rows, 16.);
        let refresh = button(mtm, "Refresh", || {});
        identify(&refresh, "chat.usage.refresh", "Refresh subscription usage");
        panel.body.addArrangedSubview(&refresh);
        let this = Rc::new(Self {
            button: anchor,
            panel,
            rows,
            refresh,
            snapshot: Default::default(),
            send,
        });
        let weak = Rc::downgrade(&this);
        bind(mtm, &this.button, move || {
            if let Some(s) = weak.upgrade() {
                let opening = !s.panel.popover.isShown();
                s.panel.show(&s.button, &s.refresh);
                if opening {
                    s.request(true);
                }
            }
        });
        let weak = Rc::downgrade(&this);
        bind(mtm, &this.refresh, move || {
            if let Some(s) = weak.upgrade() {
                s.request(true);
            }
        });
        this
    }
    fn request(&self, force: bool) {
        let scope = self
            .snapshot
            .borrow()
            .as_ref()
            .filter(|s| s.online && !s.loading)
            .and_then(|s| s.scope.clone());
        if let Some((host, provider_id)) = scope {
            (self.send)(Intent::RefreshUsage {
                host,
                provider_id,
                force,
            });
        }
    }
    pub(super) fn update(&self, state: &ClientState, provider: &str) {
        let scope = state
            .host_identity
            .clone()
            .filter(|_| !provider.is_empty())
            .map(|h| (h, provider.to_owned()));
        let model = super::session_controls::model_id(&state.state.capabilities).map(str::to_owned);
        let next = Reading {
            scope,
            usage: state.usage.clone().filter(|u| u.provider_id == provider),
            model,
            loading: state.usage_loading,
            error: state.usage_error.clone(),
            online: state.online,
        };
        if self.snapshot.borrow().as_ref() == Some(&next) {
            return;
        }
        if self
            .snapshot
            .borrow()
            .as_ref()
            .is_some_and(|v| v.scope != next.scope)
        {
            self.panel.dismiss_for_switch();
        }
        let usage = next.usage.as_ref();
        let unsupported = usage.is_some_and(|u| u.status == UsageStatus::Unsupported);
        let hidden =
            next.scope.is_none() || unsupported || (usage.is_none() && next.error.is_none());
        self.button.setHidden(hidden);
        if hidden {
            self.panel.dismiss_for_switch();
        }
        let most = usage
            .into_iter()
            .flat_map(|u| &u.windows)
            .filter(|w| {
                w.active != Some(false)
                    && (w.model.is_none() || w.model == next.model)
                    && (w.surface.is_none() || w.active == Some(true))
            })
            .filter_map(|w| Some((w, w.used_percent.filter(|n| n.is_finite())?)))
            .max_by(|a, b| a.1.total_cmp(&b.1));
        let pct = most.map(|v| v.1);
        let gauge = match pct.unwrap_or(0.) {
            v if v < 17. => "gauge.with.dots.needle.0percent",
            v if v < 42. => "gauge.with.dots.needle.33percent",
            v if v < 59. => "gauge.with.dots.needle.50percent",
            v if v < 84. => "gauge.with.dots.needle.67percent",
            _ => "gauge.with.dots.needle.100percent",
        };
        self.button
            .setImage(symbol(gauge, "Subscription usage").as_deref());
        let summary = pct.map_or_else(|| "Usage".into(), |n| format!("{n:.0}%"));
        self.button.setTitle(&NSString::from_str(&summary));
        let stale = usage.is_some_and(|u| u.status == UsageStatus::Stale);
        let description = if let Some((w, n)) = most {
            format!(
                "Subscription usage, {}, {n:.0}% used{}",
                w.label,
                if stale { ", stale" } else { "" }
            )
        } else {
            "Subscription usage unavailable".into()
        };
        self.button
            .setToolTip(Some(&NSString::from_str(&description)));
        self.button
            .setAccessibilityLabel(Some(&NSString::from_str(&description)));
        let mtm = self.button.mtm();
        for v in self.rows.arrangedSubviews() {
            self.rows.removeArrangedSubview(&v);
            v.removeFromSuperview();
        }
        if !hidden {
            if let Some(u) = usage {
                for w in &u.windows {
                    let line = row(mtm, 8.);
                    let name = label(mtm, &w.label);
                    name.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
                    line.addArrangedSubview(&name);
                    let spring = NSView::new(mtm);
                    line.addArrangedSubview(&spring);
                    if let Some(n) = w.used_percent.filter(|n| n.is_finite()) {
                        line.addArrangedSubview(&label(mtm, &format!("{n:.0}% used")));
                    }
                    super::fill_width(&self.rows, &line, 0.);
                    if let Some(at) = w.resets_at {
                        self.detail(&format!("Resets {}", date(at)));
                    }
                }
                if matches!(u.status, UsageStatus::Stale | UsageStatus::Unavailable) {
                    self.detail(if stale {
                        "Stale usage"
                    } else {
                        "Usage unavailable"
                    });
                }
                if let Some(msg) = &u.message {
                    self.detail(msg);
                }
                if let Some(at) = u.observed_at {
                    self.detail(&format!("Updated {}", date(at)));
                }
            }
            if let Some(msg) = &next.error
                && usage.and_then(|u| u.message.as_ref()) != Some(msg)
            {
                self.detail(msg);
            }
        }
        let retry = stale
            || next.error.is_some()
            || usage.is_some_and(|u| u.status == UsageStatus::Unavailable);
        let title = if next.loading {
            "Refreshing…"
        } else if retry {
            "Retry"
        } else {
            "Refresh"
        };
        self.refresh.setTitle(&NSString::from_str(title));
        self.refresh.setEnabled(next.online && !next.loading);
        self.snapshot.replace(Some(next));
        if self.panel.popover.isShown() {
            self.panel.resize();
        }
    }
    fn detail(&self, text: &str) {
        let field =
            NSTextField::wrappingLabelWithString(&NSString::from_str(text), self.rows.mtm());
        field.setTextColor(Some(&NSColor::secondaryLabelColor()));
        field.setFont(Some(&NSFont::systemFontOfSize(
            NSFont::smallSystemFontSize(),
        )));
        super::fill_width(&self.rows, &field, 0.);
    }
}
