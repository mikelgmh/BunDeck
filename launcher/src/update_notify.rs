//! Avisos del tray sobre actualizaciones: qué globo mostrar y cuándo.
//!
//! El chequeo del tray era totalmente silencioso (solo `update-status.json`
//! para el front): sin navegador abierto, "Buscar actualizaciones" no mostraba
//! nada. Estos avisos son transitorios y sin interacción; el progreso
//! detallado sigue viviendo en el panel web (`SystemUpdateDialog`).
//!
//! Política anti-spam:
//! - Chequeo manual (clic en el tray): siempre hay respuesta (buscando…,
//!   al día, lista, o el error).
//! - Chequeo automático (cada 6h): solo lo accionable (versión lista para
//!   reiniciar o fallo de descarga). Ni "buscando" ni "al día": serían dos
//!   globos al día sin novedad.

use crate::strings;

/// Resultado del chequeo/descarga relevante para avisar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateNotice {
    /// El chequeo manual arranca (tarda segundos en responder por red).
    CheckStarted,
    /// Sin nada nuevo.
    UpToDate { current: String },
    /// Versión descargada y staged: se aplica al reiniciar o desde el panel.
    StagedReady { version: String },
    /// No se pudo comprobar el manifiesto (típico: sin red).
    CheckFailed,
    /// La descarga falló a mitad.
    DownloadFailed { version: String },
}

/// `(título, cuerpo)` del globo, o `None` si este evento no avisa.
/// `manual` = el usuario lo pidió desde el tray (vs. chequeo automático).
pub fn balloon_for(manual: bool, ev: &UpdateNotice) -> Option<(String, String)> {
    balloon_for_in(strings::effective(), manual, ev)
}

/// Variante con idioma explícito (tests deterministas, sin global).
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
