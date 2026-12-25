//! Finds which account a local connection belongs to, so that only the person at the
//! desktop can approve actions: not the AI service, nor any other background service.
use std::path::Path;

/// `client` is the port the caller connected from.
pub fn uid(sysroot: &Path, listen: u16, client: u16) -> Option<u32> {
    parse(&std::fs::read_to_string(sysroot.join("proc/net/tcp")).ok()?, listen, client)
}

fn parse(table: &str, listen: u16, client: u16) -> Option<u32> {
    let port = |s: &str| u16::from_str_radix(s.rsplit(':').next()?, 16).ok();
    table.lines().skip(1).find_map(|l| {
        let f: Vec<&str> = l.split_whitespace().collect();
        let mine = f.len() > 7 && port(f[1]) == Some(client) && port(f[2]) == Some(listen);
        mine.then(|| f[7].parse().ok())?
    })
}

/// Root or an ordinary login account. System services have ids below 1000.
pub fn is_person(uid: u32) -> bool {
    uid == 0 || (1000..60000).contains(&uid)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TABLE: &str = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1B9E 00000000:0000 0A 00000000:00000000 00:00000000 00000000   990        0 1 1
   1: 0100007F:1B9E 0100007F:C350 01 00000000:00000000 00:00000000 00000000   990        0 2 1
   2: 0100007F:C350 0100007F:1B9E 01 00000000:00000000 00:00000000 00000000  1000        0 3 1";

    #[test]
    fn finds_the_callers_side_of_the_connection() {
        assert_eq!(parse(TABLE, 7070, 50000), Some(1000));
        assert_eq!(parse(TABLE, 7070, 50001), None);
        assert_eq!(parse("", 7070, 50000), None);
    }

    #[test]
    fn services_are_not_people() {
        assert!(is_person(0) && is_person(1000));
        assert!(!is_person(33) && !is_person(990) && !is_person(65534));
    }
}
