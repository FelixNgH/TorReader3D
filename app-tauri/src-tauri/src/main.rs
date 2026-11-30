// Copyright (c) 2026 TorReader.cloud. All rights reserved.
// Proprietary. See EULA.txt. Third-party notices: THIRD-PARTY-NOTICES.txt
//
// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[path = "lib.rs"]
mod lib;

fn main() {
    lib::run();
}
