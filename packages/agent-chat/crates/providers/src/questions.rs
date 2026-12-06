use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    Choice,
    wire::{Effect, NativeRequest, Wire, string},
};

pub(super) enum Source {
    Cursor(Value),
    Codex(Value),
    Muse(String),
    Claude { id: Value, input: Value },
}

struct Question {
    id: String,
    title: String,
    options: Vec<Choice>,
    min: usize,
    max: usize,
    multi: bool,
    accepts_text: bool,
}

pub(super) struct Form {
    source: Source,
    questions: Vec<Question>,
    answers: Vec<Response>,
    selected: Vec<String>,
}

impl Form {
    pub(super) fn native(&self) -> NativeRequest {
        match &self.source {
            Source::Cursor(id) | Source::Codex(id) | Source::Claude { id, .. } => {
                NativeRequest::Rpc(id.clone())
            }
            Source::Muse(id) => NativeRequest::MuseInput(id.clone()),
        }
    }
}

enum Response {
    Selected(Vec<String>),
    Typed(String),
}

impl Response {
    fn values(&self) -> &[String] {
        match self {
            Self::Selected(values) => values,
            Self::Typed(text) => std::slice::from_ref(text),
        }
    }
}

pub(super) enum Answer {
    Pick(String),
    Text(String),
    Next,
    Skip,
}

impl Wire {
    pub(super) fn questions(&mut self, source: Source, items: &Value) -> Result<Vec<Effect>> {
        let items = items.as_array().context("invalid provider questions")?;
        ensure!(!items.is_empty(), "provider questionnaire is empty");
        let mut questions = vec![];
        for item in items {
            let title = item["question"]
                .as_str()
                .or_else(|| item["prompt"].as_str())
                .context("missing question prompt")?
                .to_owned();
            let id = item["id"].as_str().unwrap_or(&title).to_owned();
            let mut options = Vec::new();
            for option in item["options"].as_array().into_iter().flatten() {
                let label = string(option, "label")?;
                options.push(Choice {
                    id: option["id"].as_str().unwrap_or(label).into(),
                    label: label.into(),
                });
            }
            let select = &item["selection"];
            let multi = item["allowMultiple"] == true
                || item["multiSelect"] == true
                || select["mode"] == "multiple";
            let min = select["minSelections"].as_u64().unwrap_or(1) as usize;
            let max = select["maxSelections"]
                .as_u64()
                .map_or(options.len(), |n| n as usize);
            let accepts_text = match &source {
                Source::Cursor(_) => false,
                Source::Muse(_) | Source::Claude { .. } => true,
                Source::Codex(_) => {
                    item["isSecret"] != true && (item["isOther"] == true || options.is_empty())
                }
            };
            questions.push(Question {
                id,
                title,
                options,
                min,
                max,
                multi,
                accepts_text,
            });
        }
        let key = Uuid::new_v4().to_string();
        self.forms.insert(
            key.clone(),
            Form {
                source,
                questions,
                answers: vec![],
                selected: vec![],
            },
        );
        self.ask_next(&key)
    }

    fn ask_next(&mut self, key: &str) -> Result<Vec<Effect>> {
        let form = self.forms.get(key).context("expired form")?;
        let q = &form.questions[form.answers.len()];
        let mut options = vec![];
        for (i, option) in q.options.iter().enumerate() {
            let selected = form.selected.contains(&option.id);
            if q.multi && !selected && form.selected.len() >= q.max {
                continue;
            }
            let label = if selected {
                format!("✓ {}", option.label)
            } else {
                option.label.clone()
            };
            options.push((
                Choice {
                    id: format!("choice-{i}"),
                    label,
                },
                vec![Effect::Select {
                    form_id: key.into(),
                    action: Answer::Pick(option.id.clone()),
                }],
            ));
        }
        if q.multi && form.selected.len() >= q.min {
            options.push((
                Choice {
                    id: "submit".into(),
                    label: "Submit selections".into(),
                },
                vec![Effect::Select {
                    form_id: key.into(),
                    action: Answer::Next,
                }],
            ));
        }
        options.push((
            Choice {
                id: "skip".into(),
                label: "Skip question set".into(),
            },
            vec![Effect::Select {
                form_id: key.into(),
                action: Answer::Skip,
            }],
        ));
        let limit = matches!(form.source, Source::Muse(_)).then_some(500);
        self.offer(
            form.native(),
            agent_chat_core::RequestKind::AnswerQuestion,
            q.title.clone(),
            options,
            q.accepts_text.then(|| (key.into(), limit)),
        )
    }

    pub(super) fn answer(&mut self, key: &str, action: Answer) -> Result<Vec<Effect>> {
        let form = self.forms.get_mut(key).context("expired form")?;
        let mut skipped = false;
        match action {
            Answer::Skip => skipped = true,
            Answer::Next => form
                .answers
                .push(Response::Selected(std::mem::take(&mut form.selected))),
            Answer::Text(text) => {
                form.selected.clear();
                form.answers.push(Response::Typed(text));
            }
            Answer::Pick(id) => {
                if form.questions[form.answers.len()].multi {
                    if let Some(i) = form.selected.iter().position(|v| v == &id) {
                        form.selected.remove(i);
                    } else {
                        form.selected.push(id);
                    }
                    return self.ask_next(key);
                }
                form.answers.push(Response::Selected(vec![id]));
            }
        }
        if !skipped && form.answers.len() < form.questions.len() {
            return self.ask_next(key);
        }
        let form = self.forms.remove(key).context("expired form")?;
        let replies = form.questions.iter().zip(&form.answers);
        let reply = match form.source {
            Source::Cursor(id) => {
                let outcome = if skipped {
                    json!({"outcome":"skipped"})
                } else {
                    json!({"outcome":"answered","answers":replies.map(|(q,a)| json!({"questionId":q.id,"selectedOptionIds":a.values()})).collect::<Vec<_>>()})
                };
                self.response(&id, json!({"outcome":outcome}))
            }
            Source::Codex(id) => {
                let mut answers = serde_json::Map::new();
                if !skipped {
                    for (q, a) in replies {
                        answers.insert(q.id.clone(), json!({"answers":a.values()}));
                    }
                }
                self.response(&id, json!({"answers":answers}))
            }
            Source::Muse(id) => {
                let mut params =
                    json!({"sessionId":self.session,"commandId":Uuid::now_v7(),"userInputId":id});
                if skipped {
                    self.rpc("userInput/cancel", params)
                } else {
                    params["answers"] = json!(
                        replies
                            .map(|(q, a)| match a {
                                Response::Typed(text) => json!({"questionId":q.id,"freeText":text}),
                                Response::Selected(values) if q.multi =>
                                    json!({"questionId":q.id,"selectedLabels":values}),
                                Response::Selected(values) =>
                                    json!({"questionId":q.id,"selectedLabel":values[0]}),
                            })
                            .collect::<Vec<_>>()
                    );
                    self.rpc("userInput/answer", params)
                }
            }
            Source::Claude { id, mut input } => {
                if skipped {
                    Self::claude_decision(
                        &id,
                        json!({"behavior":"deny","message":"User skipped the questions"}),
                    )
                } else {
                    input["answers"] = json!(
                        replies
                            .map(|(q, a)| (q.title.clone(), Value::String(a.values().join(", "))))
                            .collect::<serde_json::Map<_, _>>()
                    );
                    Self::claude_decision(&id, json!({"behavior":"allow","updatedInput":input}))
                }
            }
        };
        Ok(vec![reply])
    }
}
