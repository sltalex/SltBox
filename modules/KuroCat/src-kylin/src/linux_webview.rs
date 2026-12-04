//! Pure-Rust XShape input silhouette geometry matching `src-tauri/src/linux_webview.rs`.

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LinuxInputRegionSpec {
    pub win_log_w: i32,
    pub win_log_h: i32,
    pub full_capture: bool,
    pub locked: bool,
    pub layout: &'static str,
    pub scale_millis: u16,
    pub peek_edge: &'static str,
    pub banner_open: bool,
    pub top_offset_log: i32,
    pub left_offset_log: i32,
    pub right_offset_log: i32,
    pub is_2d_stage: bool,
    pub picker_rects: Option<[(i32, i32, i32, i32); 3]>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LinuxInputRegionShape {
    FullWindow,
    Empty,
    Rects(Vec<(i32, i32, i32, i32)>),
}

pub(crate) fn norm_box_to_logical_rect(
    bounds: [f64; 4],
    win_log_w: i32,
    win_log_h: i32,
) -> (i32, i32, i32, i32) {
    let w_f = f64::from(win_log_w.max(1));
    let h_f = f64::from(win_log_h.max(1));
    let x0 = (bounds[0] * w_f).floor() as i32;
    let y0 = (bounds[1] * h_f).floor() as i32;
    let x1 = (bounds[2] * w_f).ceil() as i32;
    let y1 = (bounds[3] * h_f).ceil() as i32;
    let cx0 = x0.clamp(0, win_log_w);
    let cy0 = y0.clamp(0, win_log_h);
    let cx1 = x1.clamp(cx0, win_log_w);
    let cy1 = y1.clamp(cy0, win_log_h);
    (cx0, cy0, cx1 - cx0, cy1 - cy0)
}

fn push_clamped_norm_rect(
    rects: &mut Vec<(i32, i32, i32, i32)>,
    nx0: f64,
    ny0: f64,
    nx1: f64,
    ny1: f64,
    win_log_w: i32,
    win_log_h: i32,
) {
    let rect = norm_box_to_logical_rect([nx0, ny0, nx1, ny1], win_log_w, win_log_h);
    if rect.2 > 0 && rect.3 > 0 {
        rects.push(rect);
    }
}

#[allow(clippy::too_many_arguments)]
fn push_oval_scanline_bands(
    rects: &mut Vec<(i32, i32, i32, i32)>,
    cx: f64,
    cy: f64,
    rx: f64,
    ry: f64,
    x_off: f64,
    y_off: f64,
    x_scale: f64,
    y_scale: f64,
    win_log_w: i32,
    win_log_h: i32,
    bands: usize,
) {
    let n = bands.max(1);
    let step = 2.0 / (n as f64);
    for i in 0..n {
        let dy0 = -1.0 + (i as f64) * step;
        let dy1 = (dy0 + step).min(1.0);
        let min_abs_dy = if dy0 <= 0.0 && dy1 >= 0.0 {
            0.0
        } else {
            dy0.abs().min(dy1.abs())
        };
        let half_w = rx * (1.0 - min_abs_dy * min_abs_dy).max(0.0).sqrt();
        if half_w <= 0.001 {
            continue;
        }
        let nx0 = x_off + (cx - half_w) * x_scale;
        let nx1 = x_off + (cx + half_w) * x_scale;
        let ny0 = y_off + (cy + dy0 * ry) * y_scale;
        let ny1 = y_off + (cy + dy1 * ry) * y_scale;
        push_clamped_norm_rect(rects, nx0, ny0, nx1, ny1, win_log_w, win_log_h);
    }
}

pub(crate) fn build_linux_input_region_shape(
    spec: &LinuxInputRegionSpec,
) -> LinuxInputRegionShape {
    if spec.win_log_w < 1 || spec.win_log_h < 1 || spec.full_capture {
        return LinuxInputRegionShape::FullWindow;
    }
    if spec.locked {
        return LinuxInputRegionShape::Empty;
    }

    let mut rects: Vec<(i32, i32, i32, i32)> = Vec::with_capacity(18);
    let win_w = spec.win_log_w;
    let win_h = spec.win_log_h;
    let top_off = spec.top_offset_log.clamp(0, (win_h - 1).max(0));
    let left_off = spec.left_offset_log.clamp(0, (win_w - 1).max(0));
    let right_off = spec.right_offset_log.clamp(0, (win_w - 1 - left_off).max(0));
    let stage_w = (win_w - left_off - right_off).max(1);
    let stage_h = (win_h - top_off).max(1);
    let stage_x0_frac = f64::from(left_off) / f64::from(win_w);
    let stage_w_frac = f64::from(stage_w) / f64::from(win_w);
    let stage_y0_frac = f64::from(top_off) / f64::from(win_h);
    let stage_h_frac = f64::from(stage_h) / f64::from(win_h);

    if spec.peek_edge == "left" {
        push_oval_scanline_bands(
            &mut rects,
            0.16,
            0.50,
            0.28,
            0.34,
            stage_x0_frac,
            stage_y0_frac,
            stage_w_frac,
            stage_h_frac,
            win_w,
            win_h,
            10,
        );
    } else if spec.peek_edge == "right" {
        push_oval_scanline_bands(
            &mut rects,
            0.84,
            0.50,
            0.28,
            0.34,
            stage_x0_frac,
            stage_y0_frac,
            stage_w_frac,
            stage_h_frac,
            win_w,
            win_h,
            10,
        );
    } else {
        let (pet_x0, pet_y0, pet_w_frac, pet_h_frac) = if spec.is_2d_stage {
            let (bw, bh) = crate::base_dimensions(spec.layout);
            let cur_scale = (f64::from(spec.scale_millis) / 1000.0).clamp(0.20, 1.50);
            let pw = ((bw * cur_scale) / f64::from(win_w)).clamp(0.05, stage_w_frac);
            let ph = ((bh * cur_scale) / f64::from(win_h)).clamp(0.05, stage_h_frac);
            (stage_x0_frac + (stage_w_frac - pw), 1.0 - ph, pw, ph)
        } else {
            (stage_x0_frac, stage_y0_frac, stage_w_frac, stage_h_frac)
        };

        let (cat_cx, cat_rx, tail_max_x, desk_min_x, desk_max_x, desk_max_y) = match spec.layout {
            "108" => (0.51, 0.21, 0.85, 0.04, 0.96, 0.95),
            "98" => (0.495, 0.23, 0.875, 0.05, 0.96, 0.94),
            _ => (0.48, 0.25, 0.90, 0.06, 0.95, 0.94),
        };
        push_oval_scanline_bands(
            &mut rects,
            cat_cx,
            0.49,
            cat_rx,
            0.27,
            pet_x0,
            pet_y0,
            pet_w_frac,
            pet_h_frac,
            win_w,
            win_h,
            10,
        );
        push_clamped_norm_rect(
            &mut rects,
            pet_x0 + 0.64 * pet_w_frac,
            pet_y0 + 0.48 * pet_h_frac,
            pet_x0 + tail_max_x * pet_w_frac,
            pet_y0 + 0.72 * pet_h_frac,
            win_w,
            win_h,
        );
        push_clamped_norm_rect(
            &mut rects,
            pet_x0 + desk_min_x * pet_w_frac,
            pet_y0 + 0.65 * pet_h_frac,
            pet_x0 + desk_max_x * pet_w_frac,
            pet_y0 + desk_max_y * pet_h_frac,
            win_w,
            win_h,
        );
    }

    if spec.banner_open {
        let limit = crate::banner_hit_ry_limit(f64::from(stage_h));
        push_clamped_norm_rect(
            &mut rects,
            0.0,
            stage_y0_frac,
            1.0,
            stage_y0_frac + limit * stage_h_frac,
            win_w,
            win_h,
        );
    }

    if let Some(picker_rects) = spec.picker_rects {
        for &(x, y, w, h) in &picker_rects {
            if w > 0 && h > 0 {
                let cx0 = x.clamp(0, win_w);
                let cy0 = y.clamp(0, win_h);
                let cx1 = (x + w).clamp(cx0, win_w);
                let cy1 = (y + h).clamp(cy0, win_h);
                if cx1 > cx0 && cy1 > cy0 {
                    rects.push((cx0, cy0, cx1 - cx0, cy1 - cy0));
                }
            }
        }
    }

    if rects.is_empty() {
        LinuxInputRegionShape::FullWindow
    } else {
        LinuxInputRegionShape::Rects(rects)
    }
}
