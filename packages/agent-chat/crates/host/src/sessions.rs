use agent_chat_protocol::{
    Action, ChatCommand, ChatEvent, ChatId, ChatSummary, CommandReceipt, ControlAction, DecisionId,
    DecisionOption, PendingDecision,
};
use agent_chat_providers::{Command, CommandKind, Event, Registry, Session};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::Arc,
};
use tokio::sync::{Mutex, mpsc};

use crate::{
    error::HostError,
    store::{ForkSource, Store, active, random_id},
};

#[cfg(test)]
mod tests;

#[derive(Default)]
struct Slot {
    sender: Option<mpsc::Sender<Command>>,
    #[cfg(any(target_os = "macos", windows))]
    closed: Option<tokio::sync::watch::Receiver<bool>>,
    instance: String,
    decisions: VecDeque<(PendingDecision, String)>,
    /// Some agents raise requests between user turns while performing background work.
    background_request: bool,
}

impl Slot {
    fn take_current(&mut self, id: &DecisionId) -> Option<String> {
        self.decisions
            .pop_front_if(|(decision, _)| decision.id == *id)
            .map(|(_, native_id)| native_id)
    }

    fn provider_command(
        &mut self,
        store: &Store,
        chat: &ChatId,
        command: ChatCommand,
    ) -> Result<Option<Command>, HostError> {
        let action = command.action;
        let native = match action {
            Action::Send { text } => Command::Prompt { text },
            Action::Submit { parts } => Command::Input {
                parts: store.input(chat, &parts)?,
            },
            Action::Steer { turn_id, parts } => Command::Steer {
                id: command.id.0,
                expected_turn: turn_id,
                parts: store.input(chat, &parts)?,
            },
            Action::Control { control } => Command::Control {
                id: command.id.0,
                action: control,
            },
            Action::Enqueue { .. }
            | Action::EditQueued { .. }
            | Action::RemoveQueued { .. }
            | Action::ResumeQueue => {
                return Ok(None);
            }
            Action::Stop => Command::Cancel,
            Action::StopTurn { turn_id } => {
                store.check_stop_target(chat, &turn_id)?;
                Command::Cancel
            }
            Action::Answer {
                decision_id,
                option_id,
            } => Command::Decide {
                request_id: self.take_current(&decision_id).ok_or_else(|| {
                    HostError::conflict("provider decision expired before dispatch")
                })?,
                option_id,
            },
            Action::Reply { decision_id, text } => Command::Reply {
                request_id: self.take_current(&decision_id).ok_or_else(|| {
                    HostError::conflict("provider decision expired before dispatch")
                })?,
                text,
            },
        };
        Ok(Some(native))
    }

    fn advance_decisions(&mut self, store: &Store, chat: &ChatId) -> Result<(), HostError> {
        if let Some((next, _)) = self.decisions.front() {
            store.record(
                chat,
                &ChatEvent::DecisionRequested {
                    decision: next.clone(),
                },
            )?;
        } else if self.background_request {
            // Answering or withdrawing an unsolicited request finishes the host's
            // interaction. The provider can still send background transcript entries.
            self.background_request = false;
            store.record(chat, &ChatEvent::TurnFinished)?;
        }
        Ok(())
    }
}

/// A slot serializes provider input with its output. Each chat has an independent
/// slot so a slow login or subprocess in one workspace cannot hold up another.
pub(crate) struct Sessions {
    db: Arc<Store>,
    pub(crate) registry: Registry,
    slots: Mutex<HashMap<String, Arc<Mutex<Slot>>>>,
    preparing: Mutex<HashSet<ChatId>>,
}

impl Sessions {
    pub(crate) fn new(db: Arc<Store>, registry: Registry) -> Self {
        Self {
            db,
            registry,
            slots: Mutex::default(),
            preparing: Mutex::default(),
        }
    }

    async fn slot(&self, id: &ChatId) -> Arc<Mutex<Slot>> {
        self.slots
            .lock()
            .await
            .entry(id.0.clone())
            .or_default()
            .clone()
    }

    pub(crate) async fn prepare(self: &Arc<Self>, chat: ChatId) -> Result<(), HostError> {
        if self.db.archived(&chat)? || !self.preparing.lock().await.insert(chat.clone()) {
            return Ok(());
        }
        let this = Arc::clone(self);
        tokio::spawn(async move {
            let entry = this.slot(&chat).await;
            let mut slot = entry.lock().await;
            let result = async {
                this.open(&chat, &mut slot).await?;
                this.advance_queue(&chat, &slot).await
            }
            .await;
            if let Err(error) = result {
                let event = ChatEvent::ControlFailed {
                    reason: format!("Could not prepare provider session: {error}"),
                };
                if let Err(error) = this.db.record(&chat, &event) {
                    tracing::warn!(%error,"could not record provider preparation failure");
                }
            }
            this.preparing.lock().await.remove(&chat);
        });
        Ok(())
    }

    pub(crate) async fn delete(&self, chat: &ChatId) -> Result<(), HostError> {
        self.db.chat(chat)?;
        let entry = self.slot(chat).await;
        let mut slot = entry.lock().await;
        self.db.delete_chat(chat)?;
        slot.instance.clear();
        if let Some(sender) = slot.sender.take() {
            let _ = sender.try_send(Command::Close);
        }
        self.slots.lock().await.remove(&chat.0);
        Ok(())
    }

    async fn open(self: &Arc<Self>, chat: &ChatId, slot: &mut Slot) -> Result<(), HostError> {
        if slot.sender.is_some() {
            return Ok(());
        }
        let result = self.start_session(chat, slot).await;
        if result.is_err() {
            self.db.clear_capabilities(chat)?;
        }
        result
    }

    #[cfg(any(target_os = "macos", windows))]
    pub(crate) async fn resume_now(self: &Arc<Self>, chat: &ChatId) -> Result<(), HostError> {
        let entry = self.slot(chat).await;
        let mut slot = entry.lock().await;
        self.open(chat, &mut slot).await
    }

    #[cfg(any(target_os = "macos", windows))]
    pub(crate) async fn retire(&self, chat: &ChatId) -> Result<(), HostError> {
        let entry = self.slot(chat).await;
        let slot = entry.lock().await;
        if !self.db.can_retire(chat)?
            || !slot.decisions.is_empty()
            || self.preparing.lock().await.contains(chat)
        {
            return Err(HostError::conflict(
                "This chat still has pending work or cannot resume safely.",
            ));
        }
        if let Some(sender) = slot.sender.clone() {
            let closed = slot.closed.clone();
            drop(slot);
            deliver(&sender, Command::Close).await?;
            if let Some(mut closed) = closed {
                tokio::time::timeout(
                    std::time::Duration::from_secs(8),
                    closed.wait_for(|done| *done),
                )
                .await
                .map_err(|_| {
                    HostError::unavailable("The previous provider did not finish shutting down.")
                })?
                .map_err(|_| {
                    HostError::unavailable("The previous provider shutdown could not be confirmed.")
                })?;
            }
        }
        Ok(())
    }

    async fn start_session(
        self: &Arc<Self>,
        chat: &ChatId,
        slot: &mut Slot,
    ) -> Result<(), HostError> {
        let dir = self.db.directory(chat)?;
        let initial = dir.resume.is_none();
        let mailbox = crate::messaging::mailbox(self.db.state_dir(), &self.db, chat)?;
        let mut session = self
            .registry
            .for_mailbox(mailbox)?
            .start_with_options(
                &dir.provider,
                &dir.directory,
                dir.resume.as_deref(),
                dir.model.as_deref().filter(|_| initial),
                dir.mode.as_deref().filter(|_| initial),
            )
            .await
            .map_err(|e| HostError::unavailable(e.to_string()))?;
        let mut buffered = VecDeque::new();
        let resume = wait_ready(&mut session, &mut buffered).await?;
        if dir
            .resume
            .as_ref()
            .is_some_and(|expected| expected != &resume)
        {
            return Err(HostError::conflict(
                "The provider did not resume the requested session.",
            ));
        }
        self.db.set_resume(chat, &resume)?;
        for (id, value) in self.db.selections(chat)? {
            let request = random_id();
            let restore = Command::Control {
                id: request.clone(),
                action: ControlAction::SetOption {
                    id: id.clone(),
                    value,
                },
            };
            deliver(&session.commands, restore).await?;
            let wait = async {
                loop {
                    match session.events.recv().await {
                        Some(Event::ControlResult { id, error }) if id == request => {
                            return Ok(error);
                        }
                        Some(Event::ConnectionLost { message } | Event::Error { message }) => {
                            return Err(HostError::unavailable(message));
                        }
                        Some(Event::Closed) | None => {
                            return Err(HostError::unavailable(
                                "provider closed while restoring settings",
                            ));
                        }
                        Some(event) => buffered.push_back(event),
                    }
                }
            };
            let failure = match tokio::time::timeout(std::time::Duration::from_secs(15), wait).await
            {
                Ok(result) => result?,
                Err(_) => Some("the provider did not confirm this selection".into()),
            };
            if let Some(reason) = failure {
                self.db.forget_selection(chat, &id, &reason)?;
            }
        }
        if initial {
            self.db
                .remember_initial(chat, dir.model.as_deref(), dir.mode.as_deref())?;
        }
        self.attach(chat, slot, dir.provider, session, buffered);
        Ok(())
    }

    fn attach(
        self: &Arc<Self>,
        chat: &ChatId,
        slot: &mut Slot,
        provider: String,
        session: Session,
        buffered: VecDeque<Event>,
    ) {
        slot.sender = Some(session.commands);
        slot.instance = random_id();
        let this = Arc::clone(self);
        let id = chat.clone();
        let generation = slot.instance.clone();
        #[cfg(any(target_os = "macos", windows))]
        let completed = {
            let (tx, rx) = tokio::sync::watch::channel(false);
            slot.closed = Some(rx);
            tx
        };
        tokio::spawn(async move {
            if let Err(error) = this
                .collect_buffered(id, generation, provider, session.events, buffered)
                .await
            {
                eprintln!("Could not record provider event: {error}");
            }
            #[cfg(any(target_os = "macos", windows))]
            completed.send_replace(true);
        });
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    pub(crate) async fn fork(
        self: &Arc<Self>,
        source: &ChatId,
        request: &agent_chat_protocol::ForkChat,
    ) -> Result<ChatSummary, HostError> {
        use crate::store::ForkReservation;
        let reservation = self.db.reserve_fork(source, request)?;
        let spec = match reservation {
            ForkReservation::Ready(chat) => return Ok(chat),
            ForkReservation::New(spec) => spec,
        };
        self.finish_fork(source, request.sequence, spec).await
    }

    pub(crate) async fn finish_fork(
        self: &Arc<Self>,
        source: &ChatId,
        sequence: u64,
        spec: ForkSource,
    ) -> Result<ChatSummary, HostError> {
        let mailbox = crate::messaging::mailbox(self.db.state_dir(), &self.db, &spec.child)?;
        let mut session = self
            .registry
            .for_mailbox(mailbox)?
            .start_fork(&spec.provider, &spec.directory, &spec.session, &spec.turn)
            .await
            .map_err(|e| HostError::unavailable(e.to_string()))?;
        let mut buffered = VecDeque::new();
        let native = wait_ready(&mut session, &mut buffered).await?;
        if native == spec.session {
            return Err(HostError::conflict(
                "provider returned the source instead of a new session",
            ));
        }
        let entry = self.slot(&spec.child).await;
        let mut slot = entry.lock().await;
        let summary = self
            .db
            .confirm_fork(source, &spec.child, sequence, &native)?;
        self.attach(&spec.child, &mut slot, spec.provider, session, buffered);
        Ok(summary)
    }

    pub(crate) async fn dispatch(
        self: &Arc<Self>,
        chat: ChatId,
        command: ChatCommand,
    ) -> Result<CommandReceipt, HostError> {
        // Validate the chat before allocating a slot for untrusted identifiers.
        self.db.chat(&chat)?;
        let entry = self.slot(&chat).await;
        let mut slot = entry.lock().await;
        let (receipt, fresh) = self.db.accept(&chat, &command)?;
        if !fresh {
            return Ok(receipt);
        }
        tracing::info!(chat_id = %chat, sequence = receipt.sequence, "accepted chat command");
        if matches!(
            command.action,
            Action::Enqueue { .. }
                | Action::EditQueued { .. }
                | Action::RemoveQueued { .. }
                | Action::ResumeQueue
        ) {
            if self.db.chat(&chat)?.status == agent_chat_protocol::TurnStatus::Idle
                && self.db.has_queue(&chat)?
            {
                match self.open(&chat, &mut slot).await {
                    Ok(()) => self.advance_queue(&chat, &slot).await?,
                    Err(error) => self.db.record(
                        &chat,
                        &ChatEvent::ControlFailed {
                            reason: format!("Queued follow-up could not start: {error}"),
                        },
                    )?,
                }
            }
            return Ok(receipt);
        }
        if matches!(command.action, Action::StopTurn { .. }) {
            // The slot prevents the next host turn from dispatching before this
            // cancellation. Never open a new provider session just to cancel.
            let delivery = match slot.provider_command(&self.db, &chat, command) {
                Ok(Some(native)) => match slot.sender.as_ref() {
                    Some(sender) => deliver(sender, native).await,
                    None => Err(HostError::unavailable("The provider session is offline")),
                },
                Ok(None) => Ok(()),
                Err(error) => Err(error),
            };
            if let Err(error) = delivery {
                self.db.record(
                    &chat,
                    &ChatEvent::ControlFailed {
                        reason: format!("Could not deliver Stop: {error}"),
                    },
                )?;
            }
            return Ok(receipt);
        }
        let answering = matches!(command.action, Action::Answer { .. } | Action::Reply { .. });
        let operation = matches!(
            command.action,
            Action::Control { .. } | Action::Steer { .. }
        );
        if matches!(command.action, Action::Steer { .. })
            && slot.sender.as_ref().is_none_or(mpsc::Sender::is_closed)
        {
            self.db.finish_operation(
                &chat,
                &command.id.0,
                Some("Cannot steer an offline provider session"),
            )?;
            return Ok(receipt);
        }
        if let Err(error) = self.open(&chat, &mut slot).await {
            let reason = format!("Provider could not start: {error}");
            if operation {
                self.db
                    .finish_operation(&chat, &command.id.0, Some(&reason))?;
            } else {
                self.db.record(&chat, &ChatEvent::Interrupted { reason })?;
            }
            return Ok(receipt);
        }
        let id = command.id.0.clone();
        let result = match slot.provider_command(&self.db, &chat, command) {
            Ok(Some(native)) => match slot.sender.as_ref() {
                Some(sender) => deliver(sender, native).await,
                None => Err(HostError::unavailable(
                    "provider stopped accepting commands",
                )),
            },
            Ok(None) => return Ok(receipt),
            Err(error) => Err(error),
        };
        if let Err(error) = result {
            if operation {
                self.db
                    .finish_operation(&chat, &id, Some(&error.to_string()))?;
            } else {
                self.db.record(
                    &chat,
                    &ChatEvent::DeliveryUnconfirmed {
                        reason: format!("Provider delivery could not be confirmed: {error}"),
                    },
                )?;
            }
        } else if answering {
            slot.advance_decisions(&self.db, &chat)?;
        }
        Ok(receipt)
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    pub(crate) fn restore_queues(self: &Arc<Self>) -> Result<(), HostError> {
        for chat in self.db.queued_idle()? {
            self.restore_queue(chat);
        }
        Ok(())
    }

    pub(crate) fn restore_queue(self: &Arc<Self>, chat: ChatId) {
        let this = Arc::clone(self);
        tokio::spawn(async move {
            let entry = this.slot(&chat).await;
            let mut slot = entry.lock().await;
            let result = async {
                this.open(&chat, &mut slot).await?;
                this.advance_queue(&chat, &slot).await
            }
            .await;
            if let Err(error) = result {
                let _ = this.db.record(
                    &chat,
                    &ChatEvent::ControlFailed {
                        reason: format!("Could not resume queued follow-up: {error}"),
                    },
                );
            }
        });
    }

    pub(crate) async fn advance_mail(self: &Arc<Self>, chat: ChatId) {
        let entry = self.slot(&chat).await;
        let mut slot = entry.lock().await;
        let result = async {
            if self.db.ready_mail(Some(&chat))?.is_empty() {
                return Ok(());
            }
            self.open(&chat, &mut slot).await?;
            self.advance_queue(&chat, &slot).await
        }
        .await;
        if let Err(error) = result {
            let _ = self.db.reject_ready_batch(
                &chat,
                &format!("Could not start the agent follow-up: {error}"),
            );
        }
    }
    async fn advance_queue(&self, chat: &ChatId, slot: &Slot) -> Result<(), HostError> {
        let Some(sender) = slot.sender.as_ref() else {
            return Ok(());
        };
        if let Some(parts) = self.db.next_queued(chat)? {
            let result = match self.db.input(chat, &parts) {
                Ok(parts) => deliver(sender, Command::Input { parts }).await,
                Err(error) => Err(error),
            };
            if let Err(error) = result {
                self.db.record(
                    chat,
                    &ChatEvent::DeliveryUnconfirmed {
                        reason: format!("Could not deliver queued follow-up: {error}"),
                    },
                )?;
            }
        }
        Ok(())
    }

    #[cfg(test)]
    async fn collect(
        &self,
        id: ChatId,
        instance: String,
        provider: String,
        events: mpsc::Receiver<Event>,
    ) -> Result<(), HostError> {
        self.collect_buffered(id, instance, provider, events, VecDeque::new())
            .await
    }

    async fn collect_buffered(
        &self,
        id: ChatId,
        instance: String,
        provider: String,
        mut events: mpsc::Receiver<Event>,
        mut buffered: VecDeque<Event>,
    ) -> Result<(), HostError> {
        let slot = self.slot(&id).await;
        loop {
            let event = match buffered.pop_front() {
                Some(event) => event,
                None => events.recv().await.unwrap_or(Event::Closed),
            };
            let mut slot = slot.lock().await;
            if slot.instance != instance {
                return Ok(());
            }
            let turn_active = active(&self.db.chat(&id)?.status);
            let recorded = match event {
                Event::UsageChanged => {
                    self.db.invalidate_usage(&provider)?;
                    continue;
                }
                Event::Rich { event } => event,
                Event::ControlResult {
                    id: operation,
                    error,
                } => {
                    self.db
                        .finish_operation(&id, &operation, error.as_deref())?;
                    if self.db.has_queue(&id)? {
                        self.advance_queue(&id, &slot).await?;
                    }
                    continue;
                }
                Event::Capabilities { models, modes } => {
                    self.db.save_options(&provider, &models, &modes)?;
                    continue;
                }
                Event::Ready { session_id } => {
                    self.db.set_resume(&id, &session_id)?;
                    continue;
                }
                Event::Text { text } => ChatEvent::AssistantDelta { text },
                Event::Tool { title, detail } => {
                    let text = if detail.is_empty() {
                        title
                    } else {
                        format!("{title}\n{detail}")
                    };
                    ChatEvent::ToolActivity { text }
                }
                Event::Request {
                    request_id,
                    kind,
                    title,
                    options,
                    accepts_text,
                    max_reply_chars,
                } => {
                    if !turn_active {
                        slot.background_request = true;
                        self.db.record(
                            &id,
                            &ChatEvent::Notice {
                                resolved_recovery: None,
                                text: "The provider requested a decision outside your last turn."
                                    .into(),
                            },
                        )?;
                    }
                    let decision = PendingDecision {
                        kind,
                        id: DecisionId(random_id()),
                        prompt: title,
                        accepts_text,
                        max_reply_chars,
                        options: options
                            .into_iter()
                            .map(|o| DecisionOption {
                                id: o.id,
                                label: o.label,
                            })
                            .collect(),
                    };
                    slot.decisions.push_back((decision.clone(), request_id));
                    if slot.decisions.len() > 1 {
                        continue;
                    }
                    ChatEvent::DecisionRequested { decision }
                }
                Event::RequestWithdrawn { request_id } => {
                    let Some(index) = slot.decisions.iter().position(|(_, id)| *id == request_id)
                    else {
                        // This provider request was already answered or ended.
                        continue;
                    };
                    let Some((decision, _)) = slot.decisions.remove(index) else {
                        return Err(anyhow::anyhow!("missing queued decision").into());
                    };
                    if index == 0 {
                        let withdrawn = ChatEvent::DecisionWithdrawn {
                            decision_id: decision.id,
                        };
                        self.db.record(&id, &withdrawn)?;
                        slot.advance_decisions(&self.db, &id)?;
                    }
                    continue;
                }
                Event::Done if turn_active => {
                    slot.decisions.clear();
                    slot.background_request = false;
                    ChatEvent::TurnFinished
                }
                Event::Error { message } if turn_active => {
                    slot.decisions.clear();
                    slot.background_request = false;
                    ChatEvent::Interrupted { reason: message }
                }
                Event::ConnectionLost { message } if turn_active => {
                    slot.decisions.clear();
                    slot.background_request = false;
                    tracing::warn!(chat_id = %id, "provider connection lost with active turn");
                    ChatEvent::DeliveryUnconfirmed { reason: message }
                }
                Event::CommandRejected {
                    command: CommandKind::Prompt,
                    message,
                } if turn_active => {
                    slot.decisions.clear();
                    ChatEvent::Interrupted { reason: message }
                }
                Event::CommandRejected { message, .. } => ChatEvent::Notice {
                    text: message,
                    resolved_recovery: None,
                },
                Event::Closed => {
                    self.db.fail_operations(
                        &id,
                        "The provider disconnected before confirming the operation.",
                    )?;
                    slot.sender = None;
                    slot.decisions.clear();
                    slot.background_request = false;
                    if turn_active {
                        let reason = "Provider disconnected before confirming the turn. Check the workspace before resending.";
                        let event = ChatEvent::DeliveryUnconfirmed {
                            reason: reason.into(),
                        };
                        self.db.record(&id, &event)?;
                    }
                    return Ok(());
                }
                _ => continue,
            };
            self.db.record(&id, &recorded)?;
            if matches!(recorded, ChatEvent::TurnFinished) {
                self.advance_queue(&id, &slot).await?;
            }
        }
    }
}

async fn deliver(sender: &mpsc::Sender<Command>, command: Command) -> Result<(), HostError> {
    tokio::time::timeout(std::time::Duration::from_secs(3), sender.send(command))
        .await
        .map_err(|_| HostError::unavailable("provider input timed out"))?
        .map_err(|_| HostError::unavailable("provider input closed"))
}

async fn wait_ready(
    session: &mut Session,
    buffered: &mut VecDeque<Event>,
) -> Result<String, HostError> {
    let wait = async {
        loop {
            match session.events.recv().await {
                Some(Event::Ready { session_id }) => return Ok(session_id),
                Some(Event::ConnectionLost { message } | Event::Error { message }) => {
                    return Err(HostError::unavailable(message));
                }
                Some(Event::Closed) | None => {
                    return Err(HostError::unavailable(
                        "provider closed before confirming session",
                    ));
                }
                Some(event) => buffered.push_back(event),
            }
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(30), wait)
        .await
        .map_err(|_| HostError::unavailable("provider did not confirm the session in time"))?
}
