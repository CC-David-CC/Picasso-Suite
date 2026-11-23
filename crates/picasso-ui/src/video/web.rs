use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use picasso_core::MediaId;
use picasso_render::{Decoded, FrameSource, VideoFrame};

#[derive(Clone, Debug, PartialEq, Eq)]
struct Request {
    path: String,
    time: i64,
    reduce: u32,
}

#[derive(Debug, Default)]
struct Picture {
    busy: bool,
    previous: Option<(Request, Arc<Decoded>)>,
    failed: Option<Request>,
}

#[derive(Debug, Default)]
struct Cache {
    pictures: HashMap<MediaId, Picture>,
    generation: u64,
}

#[derive(Debug)]
pub(super) struct VideoPool {
    state: Arc<Mutex<Cache>>,
    ctx: egui::Context,
    lane: &'static str,
}

impl VideoPool {
    pub(super) fn new(ctx: &egui::Context, lane: &'static str) -> Self {
        Self {
            state: Arc::default(),
            ctx: ctx.clone(),
            lane,
        }
    }
}

impl FrameSource for VideoPool {
    fn video_frame(
        &self,
        id: MediaId,
        path: &str,
        time: i64,
        reduce: u32,
        _wait: bool,
    ) -> VideoFrame {
        if !path.starts_with("webos:/") {
            return VideoFrame::Offline;
        }
        let wanted = Request {
            path: path.to_owned(),
            time,
            reduce,
        };
        let Some(mut state) = self.state.lock().ok() else {
            return VideoFrame::Offline;
        };
        let picture = state.pictures.entry(id).or_default();
        if picture.failed.as_ref() == Some(&wanted) {
            return VideoFrame::Offline;
        }
        let mut available = VideoFrame::Pending;
        if let Some((request, frame)) = &picture.previous {
            if request == &wanted {
                return VideoFrame::Ready(frame.clone());
            }
            if request.path == wanted.path {
                available = VideoFrame::StandIn(frame.clone());
            }
        }
        if picture.busy {
            return available;
        }
        picture.busy = true;
        drop(state);
        let state = self.state.clone();
        let ctx = self.ctx.clone();
        let lane = self.lane;
        wasm_bindgen_futures::spawn_local(async move {
            let decoded =
                crate::workspace::video_frame(&wanted.path, wanted.time, wanted.reduce, lane).await;
            if let Ok(mut state) = state.lock() {
                let picture = state.pictures.entry(id).or_default();
                if let Some(decoded) = decoded {
                    picture.previous = Some((wanted, Arc::new(decoded)));
                    picture.failed = None;
                } else {
                    picture.failed = Some(wanted);
                }
                picture.busy = false;
                state.generation = state.generation.wrapping_add(1);
            }
            ctx.request_repaint();
        });
        available
    }

    fn generation(&self) -> u64 {
        self.state.lock().map(|state| state.generation).unwrap_or(0)
    }
}
