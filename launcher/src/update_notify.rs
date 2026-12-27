//! Tray notices about updates: which balloon to show and when.
//!
//! The tray check used to be completely silent (only `update-status.json`
//! for the front): with no browser open, "Buscar actualizaciones" showed
//! nothing. These notices are transient and non-interactive; detailed
//! progress still lives in the web panel (`SystemUpdateDialog`).
//!
//! Anti-spam policy:
//! - Manual check (tray click): there is always a response (checking…,
//!   up to date, ready, or the error).
//! - Automatic check (every 6h): only actionable items (version ready to
//!   restart on, or download failure). Neither "checking" nor "up to date":
//!   balloons a day with nothing new.

use crate::strings;

/// Result of the check/download worth notifying about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateNotice {
    /// The manual check starts (takes seconds to answer over the network).
    CheckStarted,
    /// Nothing new.
    UpToDate { current: String },
    /// Version downloaded and staged: applied on restart or from the panel.
    StagedReady { version: String },
    /// The manifest could not be checked (typical: no network).
    CheckFailed,
    /// The download failed midway.
    DownloadFailed { version: String },
}

/// Balloon `(title, body)`, or `None` when this event does not notify.
/// `manual` = the user asked from the tray (vs. automatic check).
pub fn balloon_for(manual: bool, ev: &UpdateNotice) -> Option<(String, String)> {
    balloon_for_in(strings::effective(), manual, ev)
}

/// Variant with explicit language (deterministic tests, no global).
pub fn balloon_for_in(
    lang: strings::Lang,
    manual: bool,
    ev: &UpdateNotice,
) -> Option<(String, String)> {
    let t = |key: &str| strings::get_in(lang, key).to_string();
    let f = |key: &str, args: &[(&str, &str)]| strings::format_in(lang, key, args);
    match ev {
        UpdateNotice::CheckStarted if manual => {
            Some((t("tray.balloon_checking_title"), t("tray.balloon_checking")))
        }
        UpdateNotice::UpToDate { current } if manual => Some((
            t("tray.balloon_uptodate_title"),
            f("tray.balloon_uptodate", &[("current", current)]),
        )),
        UpdateNotice::StagedReady { version } => Some((
            f("tray.balloon_ready_title", &[("version", version)]),
            t("tray.balloon_ready"),
        )),
        UpdateNotice::CheckFailed if manual => {
            Some((t("tray.balloon_check_failed_title"), t("tray.balloon_check_failed")))
        }
        UpdateNotice::DownloadFailed { version } => Some((
            f("tray.balloon_download_failed_title", &[("version", version)]),
            t("tray.balloon_download_failed"),
        )),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::strings::Lang;

    fn balloon(manual: bool, ev: &UpdateNotice) -> Option<(String, String)> {
        balloon_for_in(Lang::Es, manual, ev)
    }

    #[test]
    fn manual_siempre_responde() {
        let (t, b) = balloon(true, &UpdateNotice::CheckStarted).unwrap();
        assert!(t.contains("Buscando") && b.contains("segundos"));
        let (_, b) = balloon(
            true,
            &UpdateNotice::UpToDate {
                current: "1.2.3".to_string(),
            },
        )
        .unwrap();
        assert!(b.contains("1.2.3"));
        assert!(balloon(true, &UpdateNotice::CheckFailed).is_some());
    }

    #[test]
    fn automatico_solo_lo_accionable() {
        assert!(balloon(false, &UpdateNotice::CheckStarted).is_none());
        assert!(
            balloon(false, &UpdateNotice::UpToDate {
                current: "1.2.3".to_string()
            })
            .is_none()
        );
        assert!(balloon(false, &UpdateNotice::CheckFailed).is_none());
        let (t, _) = balloon(
            false,
            &UpdateNotice::StagedReady {
                version: "2.0.0".to_string(),
            },
        )
        .unwrap();
        assert!(t.contains("2.0.0"));
        assert!(
            balloon(false, &UpdateNotice::DownloadFailed {
                version: "2.0.0".to_string()
            })
            .is_some()
        );
    }

    #[test]
    fn textos_en_ingles_si_toca() {
        let (t, _) =
            balloon_for_in(Lang::En, true, &UpdateNotice::CheckStarted).unwrap();
        assert!(t.contains("Checking"));
    }
}
