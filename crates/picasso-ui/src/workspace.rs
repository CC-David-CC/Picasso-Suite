//! The browser app's Files and media host.

use egui::Context;
use js_sys::{Array, Function, Promise, Reflect, Uint8Array};
use wasm_bindgen::{closure::Closure, JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;

use crate::platform::{ImportedFile, Inbox, Incoming};

fn get(value: &JsValue, key: &str) -> JsValue {
    Reflect::get(value, &key.into()).unwrap_or(JsValue::UNDEFINED)
}

fn host() -> JsValue {
    get(&js_sys::global(), "picassoWorkspace")
}

pub(crate) fn mounted() -> bool {
    host().is_object()
}

pub(crate) fn call(method: &str, args: &[JsValue]) -> Option<JsValue> {
    let host = host();
    let function = get(&host, method).dyn_into::<Function>().ok()?;
    function.apply(&host, &args.iter().collect::<Array>()).ok()
}

pub(crate) async fn request(method: &str, args: &[JsValue]) -> Result<JsValue, String> {
    let promise = call(method, args)
        .and_then(|value| value.dyn_into::<Promise>().ok())
        .ok_or_else(|| "WebOS Files is unavailable.".to_string())?;
    JsFuture::from(promise).await.map_err(|error| {
        get(&error, "message")
            .as_string()
            .unwrap_or_else(|| "The browser could not finish this action.".to_string())
    })
}

fn read_import(value: &JsValue) -> Option<ImportedFile> {
    let name = get(value, "name").as_string()?;
    let path = get(value, "path").as_string()?;
    let bytes = get(value, "bytes");
    let bytes = if bytes.is_object() {
        Uint8Array::new(&bytes).to_vec()
    } else {
        Vec::new()
    };
    Some(ImportedFile {
        name,
        path: Some(path),
        bytes,
    })
}

fn incoming_project(value: &JsValue) -> Option<Incoming> {
    let file = read_import(value)?;
    Some(Incoming::Project {
        name: file.name,
        path: file.path,
        bytes: file.bytes,
    })
}

pub(crate) fn connect(inbox: &Inbox, ctx: &Context) {
    if !mounted() {
        return;
    }
    let queue = inbox.clone();
    let repaint = ctx.clone();
    let open = Closure::<dyn Fn(JsValue)>::new(move |value| {
        if let Some(project) = incoming_project(&value) {
            queue.push(&repaint, project);
        }
    });
    call("onOpen", &[open.into_js_value()]);
    let queue = inbox.clone();
    let repaint = ctx.clone();
    let page = Closure::<dyn Fn(String)>::new(move |name: String| {
        if let Some(page) = crate::chrome::page_from_name(&name) {
            queue.push(&repaint, Incoming::WorkspacePage(page));
        }
    });
    call("onPage", &[page.into_js_value()]);
    call("ready", &[]);
}

pub(crate) fn pick_media(inbox: Inbox, ctx: Context) {
    wasm_bindgen_futures::spawn_local(async move {
        match request("pickMedia", &[]).await {
            Ok(value) => {
                if let Some(file) = read_import(&value) {
                    inbox.push(&ctx, Incoming::Media(vec![file]));
                }
            }
            Err(error) => inbox.push(&ctx, Incoming::Error(error)),
        }
    });
}

pub(crate) fn pick_project(inbox: Inbox, ctx: Context) {
    wasm_bindgen_futures::spawn_local(async move {
        match request("pickProject", &[]).await {
            Ok(value) => {
                if let Some(project) = incoming_project(&value) {
                    inbox.push(&ctx, project);
                }
            }
            Err(error) => inbox.push(&ctx, Incoming::Error(error)),
        }
    });
}

pub(crate) fn write_project(
    inbox: Inbox,
    ctx: Context,
    epoch: u64,
    known: Option<String>,
    name: String,
    bytes: Vec<u8>,
    media: Vec<String>,
) {
    wasm_bindgen_futures::spawn_local(async move {
        let paths: Array = media.iter().map(|path| JsValue::from_str(path)).collect();
        let known = known.as_deref().map_or(JsValue::NULL, JsValue::from_str);
        let args = [
            known,
            name.into(),
            Uint8Array::from(bytes.as_slice()).into(),
            paths.into(),
        ];
        let result = request("saveProject", &args).await.map(|value| {
            get(&value, "path")
                .as_string()
                .zip(get(&value, "name").as_string())
        });
        inbox.push(&ctx, Incoming::WorkspaceSave { epoch, result });
    });
}

pub(crate) fn image(path: &str) -> Option<Vec<u8>> {
    let value = call("image", &[path.into()])?;
    value.is_object().then(|| Uint8Array::new(&value).to_vec())
}

pub(crate) fn duration(path: &str) -> Option<f64> {
    call("duration", &[path.into()])?.as_f64()
}

pub(crate) async fn video_frame(
    path: &str,
    time_us: i64,
    reduction: u32,
    lane: &str,
) -> Option<picasso_render::Decoded> {
    let args = [
        path.into(),
        (time_us as f64 / 1_000_000.0).into(),
        reduction.into(),
        lane.into(),
    ];
    let result = request("videoFrame", &args).await.ok()?;
    let width = get(&result, "width").as_f64()? as u32;
    let height = get(&result, "height").as_f64()? as u32;
    let rgba = Uint8Array::new(&get(&result, "rgba")).to_vec();
    (width > 0
        && width <= 1280
        && height > 0
        && height <= 720
        && rgba.len() == width as usize * height as usize * 4)
        .then_some(picasso_render::Decoded {
            width,
            height,
            rgba,
        })
}

pub(crate) fn bind(path: Option<&str>) {
    let path = path.filter(|path| path.starts_with("webos:/"));
    call("bind", &[path.map_or(JsValue::NULL, JsValue::from_str)]);
}

pub(crate) fn status(text: &str) {
    call("status", &[text.into()]);
}
