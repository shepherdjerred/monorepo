//! CLI for managed sessions to communicate through their Agent Chat host.
use agent_chat_client::mailbox::Mailbox;
use agent_chat_protocol::{AgentChatInfo, AgentMessage, AgentSend};
use anyhow::{Context, Result, anyhow, ensure};
use clap::{Parser, Subcommand};
use serde::Serialize;
use std::{env, path::PathBuf};
use uuid::Uuid;

#[derive(Parser)]
#[command(version, about)]
struct Cli {
    /// Emit machine-readable JSON.
    #[arg(long, global = true)]
    json: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Discover managed conversations on this host and directly linked hosts.
    #[command(subcommand)]
    Chats(Chats),
    /// Inspect a conversation.
    #[command(subcommand)]
    Chat(Chat),
    /// Send agent-attributed input and check its delivery.
    #[command(subcommand)]
    Message(Message),
}

#[derive(Subcommand)]
enum Chats {
    List,
}
#[derive(Subcommand)]
enum Chat {
    Status { address: String },
}
#[derive(Subcommand)]
enum Message {
    Send {
        /// HOST/CHAT from chats list.
        to: String,
        text: String,
        /// Add to the recipient's next batch (the default).
        #[arg(long, conflicts_with = "steer")]
        queue: bool,
        /// Deliver to the currently observed active turn.
        #[arg(long)]
        steer: bool,
        /// Stable sender-chosen key. Reuse this when retrying a queued send.
        #[arg(long, alias = "key")]
        idempotency_key: Option<String>,
    },
    Status {
        id: String,
    },
}

fn print_json(data: &impl Serialize) -> Result<()> {
    println!("{}", serde_json::to_string(data)?);
    Ok(())
}

fn show_chat(chat: &AgentChatInfo) {
    println!(
        "{}\t{}\t{}\t{}\t{:?}\t{}\t{} agents, {} commands",
        chat.address,
        chat.project,
        chat.provider,
        chat.title,
        chat.state,
        chat.reason,
        chat.children,
        chat.commands
    );
}

fn show_receipt(receipt: &AgentMessage, json: bool) -> Result<()> {
    if json {
        return print_json(receipt);
    }
    println!(
        "{}\t{:?}\t{} → {}",
        receipt.id, receipt.status, receipt.from, receipt.to
    );
    if let Some(reason) = &receipt.detail {
        println!("{reason}");
    }
    Ok(())
}

fn target(mailbox: &Mailbox, address: &str) -> Result<AgentChatInfo> {
    mailbox
        .chats()
        .map_err(anyhow::Error::msg)?
        .into_iter()
        .find(|chat| chat.address == address)
        .ok_or_else(|| anyhow!("No reachable managed chat has address {address}"))
}

fn run(cli: Cli) -> Result<()> {
    let path = env::var_os("AGENT_CHAT_MAILBOX_FILE")
        .context("Run agent-chatctl inside a managed Agent Chat session")?;
    let mailbox = Mailbox::open(&PathBuf::from(path)).map_err(anyhow::Error::msg)?;
    match cli.command {
        Command::Chats(Chats::List) => {
            let chats = mailbox.chats().map_err(anyhow::Error::msg)?;
            if cli.json {
                return print_json(&chats);
            }
            for chat in chats {
                show_chat(&chat);
            }
        }
        Command::Chat(Chat::Status { address }) => {
            let chat = target(&mailbox, &address)?;
            if cli.json {
                return print_json(&chat);
            }
            show_chat(&chat);
        }
        Command::Message(Message::Send {
            to,
            text,
            queue: _,
            steer,
            idempotency_key,
        }) => {
            ensure!(!text.trim().is_empty(), "The message is empty");
            let expected_turn = if steer {
                let chat = target(&mailbox, &to)?;
                ensure!(
                    chat.can_steer,
                    "The recipient cannot accept steering on its current turn"
                );
                Some(chat.turn.context("The recipient has no active turn")?)
            } else {
                None
            };
            let key = idempotency_key.unwrap_or_else(|| Uuid::new_v4().to_string());
            let request = AgentSend {
                to,
                text,
                key,
                steer,
                expected_turn,
            };
            let receipt = mailbox
                .send(&request)
                .map_err(anyhow::Error::msg)
                .with_context(|| {
                    format!("Message send failed (idempotency key {})", request.key)
                })?;
            show_receipt(&receipt, cli.json)?;
            ensure!(
                !matches!(
                    receipt.status,
                    agent_chat_protocol::MessageStatus::Rejected
                        | agent_chat_protocol::MessageStatus::Unconfirmed
                ),
                "Message {}: {}",
                receipt.id,
                receipt
                    .detail
                    .as_deref()
                    .unwrap_or("delivery could not be confirmed")
            );
        }
        Command::Message(Message::Status { id }) => {
            let receipt = mailbox.receipt(&id).map_err(anyhow::Error::msg)?;
            show_receipt(&receipt, cli.json)?;
        }
    }
    Ok(())
}

fn main() -> std::process::ExitCode {
    let cli = Cli::parse();
    let json = cli.json;
    if let Err(error) = run(cli) {
        if json {
            eprintln!("{}", serde_json::json!({"error": format!("{error:#}")}));
        } else {
            eprintln!("{error:#}");
        }
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}
