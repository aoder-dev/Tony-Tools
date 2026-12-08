//! Cross-platform replacement for check.ps1, install.ps1 and package.ps1.

mod checks;
mod install;
mod native;
mod package;
mod util;

use std::path::PathBuf;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(code) => std::process::exit(code),
        Err(error) => {
            eprintln!("xtask: {error}");
            std::process::exit(2);
        }
    }
}

fn run(args: &[String]) -> Result<i32, String> {
    let Some(command) = args.first() else {
        print_usage();
        return Ok(2);
    };
    if command == "--help" || command == "-h" || command == "help" {
        print_usage();
        return Ok(0);
    }
    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        print_usage();
        return Ok(0);
    }

    let root = util::find_repo_root()?;
    match command.as_str() {
        "check" => {
            if args.len() > 1 {
                return Err("check takes no arguments".into());
            }
            let passed = checks::run(&root)?;
            Ok(if passed { 0 } else { 1 })
        }
        "native" => {
            if args.len() > 1 {
                return Err("native takes no arguments".into());
            }
            native::build(&root, false)?;
            Ok(0)
        }
        "package" => {
            let options = parse_package(&args[1..])?;
            package::run(&root, &options)?;
            Ok(0)
        }
        "install" => {
            let (repair, uninstall, silent) = parse_install(&args[1..])?;
            install::run(&root, repair, uninstall, silent)?;
            Ok(0)
        }
        other => Err(format!("unknown subcommand '{other}' (try --help)")),
    }
}

fn parse_package(args: &[String]) -> Result<package::Options, String> {
    let mut options = package::Options::default();
    let mut index = 0usize;
    while index < args.len() {
        match args[index].as_str() {
            "--no-build" => options.no_build = true,
            "--sign" => options.sign = true,
            "--cert" => {
                index += 1;
                options.cert = Some(PathBuf::from(
                    args.get(index)
                        .ok_or("--cert requires a path to a .p12 file")?,
                ));
            }
            "--password-env" => {
                index += 1;
                options.password_env = Some(
                    args.get(index)
                        .ok_or("--password-env requires a variable name")?
                        .clone(),
                );
            }
            "--zxp" | "--zxpsigncmd" => {
                index += 1;
                options.zxp_tool = Some(PathBuf::from(
                    args.get(index)
                        .ok_or("--zxp requires a path to ZXPSignCmd")?,
                ));
            }
            "--output" => {
                index += 1;
                options.output = Some(PathBuf::from(
                    args.get(index).ok_or("--output requires a directory")?,
                ));
            }
            other => return Err(format!("unknown package option '{other}'")),
        }
        index += 1;
    }
    if options.sign && options.cert.is_none() {
        return Err("--sign requires --cert <path-to-p12>".into());
    }
    Ok(options)
}

fn parse_install(args: &[String]) -> Result<(bool, bool, bool), String> {
    let mut repair = false;
    let mut uninstall = false;
    let mut silent = false;
    for arg in args {
        match arg.as_str() {
            "--repair" => repair = true,
            "--uninstall" => uninstall = true,
            "--silent" => silent = true,
            other => return Err(format!("unknown install option '{other}'")),
        }
    }
    Ok((repair, uninstall, silent))
}

fn print_usage() {
    println!(
        "tony-tools xtask\n\n\
Usage:\n  \
cargo xtask check\n      Static checks: manifest, versions (manifest/Cargo/main.js/index.html),\n      duplicate ids, $id() resolution, tab/page pairing, host functions, balance.\n  \
cargo xtask native\n      Build crates/tony-core (release) and copy it to native/<platform>/tony_core.node.\n  \
cargo xtask package [--no-build] [--output <dir>] [--sign --cert <p12> [--password-env VAR] [--zxp <tool>]]\n      Stage the runtime allowlist and write dist/Tony-Tools-<version>.zip (or .zxp).\n  \
cargo xtask install [--repair] [--uninstall] [--silent]\n      Copy the payload into the user's CEP extensions folder and set PlayerDebugMode.\n\n\
The certificate password is read from $TONY_CERT_PASSWORD (or --password-env) and is\nnever printed. ZXPSignCmd itself requires it as an argument, so it is visible to the\nchild process only for the duration of the signing call.\n"
    );
}
