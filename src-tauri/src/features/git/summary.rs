//! 终端信息栏用的 Git 实时摘要：一次打开仓库取分支与变更计数。

use super::wsl::{
    effective_git_project_path, is_porcelain_conflict, resolve_wsl_mnt_git_project_path,
    run_wsl_git,
};
use super::{
    is_nested_repo_entry, is_not_git_repository_error, open_git_repo, pending_git_operation,
    GitBranchStatus, NOT_GIT_REPOSITORY_CODE,
};
use git2::StatusOptions;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLiveStatusRequest {
    pub project_path: String,
    #[serde(default)]
    pub include_changes: bool,
}

#[derive(Clone, Copy, Default, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusSummary {
    pub staged: usize,
    pub unstaged: usize,
    pub untracked: usize,
    pub conflicts: usize,
    /// 按条目去重的变更文件总数（同一文件多状态只计一次）。
    pub changed: usize,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitLiveStatus {
    pub branch: GitBranchStatus,
    pub changes: Option<GitStatusSummary>,
}

// 只读汇总当前仓库的分支、上游跟踪与进行中的操作。
pub(super) fn branch_status_for_repo(repo: &git2::Repository) -> GitBranchStatus {
    // 进行中的操作需要在 detached 早返回前计算。git2 对 cherry-pick/revert
    // 没有单独的 RepositoryState，按 git-dir 标记补齐这两种状态。
    let pending_op = pending_git_operation(repo);

    let empty = GitBranchStatus {
        branch: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        has_upstream: false,
        detached: false,
        pending_op: pending_op.clone(),
    };

    // HEAD 不存在 → unborn 分支（尚无提交）。
    let head = match repo.head() {
        Ok(h) => h,
        Err(_) => return empty,
    };

    let detached = repo.head_detached().unwrap_or(false);
    let branch = head.shorthand().map(|s| s.to_string());
    let local_oid = head.target();

    if detached {
        return GitBranchStatus {
            branch: None,
            detached: true,
            ..empty
        };
    }

    // 查 upstream 与 ahead/behind。
    let mut upstream = None;
    let mut ahead = 0usize;
    let mut behind = 0usize;
    let mut has_upstream = false;

    if let Some(shorthand) = head.shorthand() {
        if let Ok(local_branch) = repo.find_branch(shorthand, git2::BranchType::Local) {
            if let Ok(up) = local_branch.upstream() {
                has_upstream = true;
                if let Ok(Some(name)) = up.name() {
                    upstream = Some(name.to_string());
                }
                if let (Some(local), Some(up_oid)) = (local_oid, up.get().target()) {
                    if let Ok((a, b)) = repo.graph_ahead_behind(local, up_oid) {
                        ahead = a;
                        behind = b;
                    }
                }
            }
        }
    }

    GitBranchStatus {
        branch,
        upstream,
        ahead,
        behind,
        has_upstream,
        detached: false,
        pending_op,
    }
}

// 按路径是否为 WSL UNC 选择 native 或 WSL 计数路径。
fn live_status(project_path: &str, include_changes: bool) -> Result<GitLiveStatus, String> {
    let trimmed = project_path.trim();
    if let Some((distro, linux_path)) = crate::wsl::parse_wsl_unc_path(trimmed) {
        if let Some(windows_path) = resolve_wsl_mnt_git_project_path(&distro, &linux_path) {
            return native_live_status(&windows_path, include_changes);
        }
        let repo = open_git_repo(Path::new(trimmed)).map_err(|e| format!("open_repo_failed: {e}"))?;
        let branch = branch_status_for_repo(&repo);
        let changes = if include_changes {
            Some(wsl_status_summary(&distro, &linux_path)?)
        } else {
            None
        };
        return Ok(GitLiveStatus { branch, changes });
    }
    let effective = effective_git_project_path(trimmed);
    native_live_status(&effective, include_changes)
}

// 本地仓库走 libgit2 状态扫描，不计算行数统计。
fn native_live_status(project_path: &str, include_changes: bool) -> Result<GitLiveStatus, String> {
    let path = Path::new(project_path);
    if !path.exists() {
        return Err("path_not_found".to_string());
    }
    let repo = open_git_repo(path).map_err(|error| {
        if is_not_git_repository_error(&error) {
            NOT_GIT_REPOSITORY_CODE.to_string()
        } else {
            format!("open_repo_failed: {error}")
        }
    })?;
    let branch = branch_status_for_repo(&repo);
    let changes = if include_changes {
        Some(native_status_summary(&repo)?)
    } else {
        None
    };
    Ok(GitLiveStatus { branch, changes })
}

// 本地仓库变更计数：冲突只计冲突列，同一文件多状态只计一次 changed。
fn native_status_summary(repo: &git2::Repository) -> Result<GitStatusSummary, String> {
    let mut opts = StatusOptions::new();
    opts.include_untracked(true);
    opts.recurse_untracked_dirs(true);
    let statuses = repo
        .statuses(Some(&mut opts))
        .map_err(|err| format!("status_failed: {err}"))?;
    let mut summary = GitStatusSummary::default();
    for entry in statuses.iter() {
        let file_path = entry.path().unwrap_or("");
        if file_path.is_empty() || is_nested_repo_entry(repo, file_path) {
            continue;
        }
        let status = entry.status();
        if status.is_conflicted() {
            summary.conflicts += 1;
            summary.changed += 1;
            continue;
        }
        let mut counted = false;
        if status.is_wt_new() {
            summary.untracked += 1;
            counted = true;
        }
        if status.intersects(
            git2::Status::INDEX_NEW
                | git2::Status::INDEX_MODIFIED
                | git2::Status::INDEX_DELETED
                | git2::Status::INDEX_RENAMED
                | git2::Status::INDEX_TYPECHANGE,
        ) {
            summary.staged += 1;
            counted = true;
        }
        if status.intersects(
            git2::Status::WT_MODIFIED
                | git2::Status::WT_DELETED
                | git2::Status::WT_RENAMED
                | git2::Status::WT_TYPECHANGE,
        ) {
            summary.unstaged += 1;
            counted = true;
        }
        if counted {
            summary.changed += 1;
        }
    }
    Ok(summary)
}

// WSL 仓库变更计数：沿用 git status 的 NUL 分隔 porcelain 格式。
fn wsl_status_summary(distro: &str, linux_path: &str) -> Result<GitStatusSummary, String> {
    let stdout = run_wsl_git(
        distro,
        linux_path,
        &["status", "--porcelain=v1", "-z", "-unormal"],
    )
    .map_err(|error| {
        if error == "not_git_repository" {
            NOT_GIT_REPOSITORY_CODE.to_string()
        } else {
            error
        }
    })?;
    Ok(count_wsl_git_status(&stdout))
}

// 按 porcelain XY 列统计状态；重命名/复制的旧路径记录被跳过。
fn count_wsl_git_status(stdout: &[u8]) -> GitStatusSummary {
    let records: Vec<&[u8]> = stdout
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty())
        .collect();
    let mut summary = GitStatusSummary::default();
    let mut index = 0usize;
    while index < records.len() {
        let record = records[index];
        index += 1;
        if record.len() < 4 {
            continue;
        }
        let x = record[0];
        let y = record[1];
        if x == b'?' && y == b'?' {
            summary.untracked += 1;
            summary.changed += 1;
        } else if is_porcelain_conflict(x, y) {
            summary.conflicts += 1;
            summary.changed += 1;
        } else {
            if x != b' ' {
                summary.staged += 1;
            }
            if y != b' ' {
                summary.unstaged += 1;
            }
            if x != b' ' || y != b' ' {
                summary.changed += 1;
            }
        }
        // `git status -z` 在重命名/复制后多输出一条旧路径记录。
        if x == b'R' || x == b'C' {
            index += 1;
        }
    }
    summary
}

#[tauri::command]
// 只读查询当前仓库分支与工作区变更计数，供终端信息栏按会话轮询。
pub async fn git_live_status(
    request: GitLiveStatusRequest,
) -> Result<GitLiveStatus, String> {
    let project_path = request.project_path.trim().to_string();
    if project_path.is_empty() || project_path.len() > 4096 {
        return Err("invalid_git_live_status_request".to_string());
    }
    tokio::task::spawn_blocking(move || live_status(&project_path, request.include_changes))
        .await
        .map_err(|error| format!("task_failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use git2::{IndexAddOption, Repository, Signature};
    use std::fs;

    // 初始化带基线提交的临时仓库。
    fn init_temp_repo() -> (tempfile::TempDir, String) {
        let temp = tempfile::tempdir().unwrap();
        let repo = Repository::init(temp.path()).unwrap();
        fs::write(temp.path().join("tracked.txt"), "base\n").unwrap();
        let mut index = repo.index().unwrap();
        index
            .add_all(["tracked.txt"], IndexAddOption::DEFAULT, None)
            .unwrap();
        index.write().unwrap();
        let tree_id = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_id).unwrap();
        let sig = Signature::now("CLI Manager", "cli-manager@example.com").unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "initial", &tree, &[])
            .unwrap();
        let path = temp.path().to_string_lossy().to_string();
        (temp, path)
    }

    // 将指定文件加入索引并写回。
    fn stage_file(repo: &Repository, path: &str) {
        let mut index = repo.index().unwrap();
        index.add_path(Path::new(path)).unwrap();
        index.write().unwrap();
    }

    #[test]
    // 干净仓库返回当前分支与全零计数，未请求变更时不计算计数。
    fn live_git_status_reports_branch_and_zero_counts() {
        let (_temp, path) = init_temp_repo();
        let repo = Repository::open(&path).unwrap();
        let branch = repo.head().unwrap().shorthand().unwrap().to_string();
        let status = live_status(&path, true).unwrap();
        assert_eq!(status.branch.branch.as_deref(), Some(branch.as_str()));
        assert!(!status.branch.detached);
        assert_eq!(status.branch.pending_op, None);
        assert_eq!(status.changes, Some(GitStatusSummary::default()));
        assert!(live_status(&path, false).unwrap().changes.is_none());
    }

    #[test]
    // 同文件暂存后再修改同时计入 staged 与 unstaged，但 changed 只计一次。
    fn live_git_status_counts_staged_unstaged_untracked_and_both() {
        let (temp, path) = init_temp_repo();
        let repo = Repository::open(&path).unwrap();
        fs::write(temp.path().join("tracked.txt"), "changed\n").unwrap();
        fs::write(temp.path().join("staged.txt"), "new\n").unwrap();
        stage_file(&repo, "staged.txt");
        fs::write(temp.path().join("both.txt"), "one\n").unwrap();
        stage_file(&repo, "both.txt");
        fs::write(temp.path().join("both.txt"), "two\n").unwrap();
        fs::write(temp.path().join("untracked.txt"), "u\n").unwrap();
        let summary = live_status(&path, true).unwrap().changes.unwrap();
        assert_eq!(summary.staged, 2);
        assert_eq!(summary.unstaged, 2);
        assert_eq!(summary.untracked, 1);
        assert_eq!(summary.conflicts, 0);
        assert_eq!(summary.changed, 4);
    }

    #[test]
    // 普通目录返回非仓库错误码，缺失路径返回 path_not_found。
    fn live_git_status_handles_plain_and_missing_directories() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().to_string_lossy().to_string();
        assert_eq!(
            live_status(&path, true).unwrap_err(),
            NOT_GIT_REPOSITORY_CODE.to_string()
        );
        let missing = temp.path().join("missing").to_string_lossy().to_string();
        assert_eq!(live_status(&missing, true).unwrap_err(), "path_not_found");
    }

    #[test]
    // 合并冲突条目只计入 conflicts，不再计入 staged/unstaged。
    fn live_git_status_counts_conflicts_exclusively() {
        let (temp, path) = init_temp_repo();
        let repo = Repository::open(&path).unwrap();
        let sig = Signature::now("CLI Manager", "cli-manager@example.com").unwrap();
        let base_branch = repo.head().unwrap().shorthand().unwrap().to_string();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        repo.branch("other", &head, false).unwrap();
        repo.set_head("refs/heads/other").unwrap();
        fs::write(temp.path().join("tracked.txt"), "theirs\n").unwrap();
        stage_file(&repo, "tracked.txt");
        let other_tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
        let other_parent = repo.head().unwrap().peel_to_commit().unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "theirs", &other_tree, &[&other_parent])
            .unwrap();
        repo.set_head(&format!("refs/heads/{base_branch}")).unwrap();
        repo.checkout_head(Some(git2::build::CheckoutBuilder::new().force()))
            .unwrap();
        fs::write(temp.path().join("tracked.txt"), "ours\n").unwrap();
        stage_file(&repo, "tracked.txt");
        let our_tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
        let our_parent = repo.head().unwrap().peel_to_commit().unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "ours", &our_tree, &[&our_parent])
            .unwrap();
        let other_oid = repo.refname_to_id("refs/heads/other").unwrap();
        let annotated = repo.find_annotated_commit(other_oid).unwrap();
        repo.merge(&[&annotated], None, None).unwrap();
        let summary = live_status(&path, true).unwrap().changes.unwrap();
        assert_eq!(summary.conflicts, 1);
        assert_eq!(summary.staged, 0);
        assert_eq!(summary.unstaged, 0);
        assert_eq!(summary.changed, 1);
    }

    #[test]
    // detached HEAD 与进行中的合并操作都能被识别。
    fn live_git_status_reports_detached_head_and_pending_op() {
        let (_temp, path) = init_temp_repo();
        let repo = Repository::open(&path).unwrap();
        let head_oid = repo.head().unwrap().target().unwrap();
        repo.set_head_detached(head_oid).unwrap();
        let status = live_status(&path, false).unwrap();
        assert!(status.branch.detached);
        assert_eq!(status.branch.branch, None);
        assert!(status.changes.is_none());
        fs::write(repo.path().join("MERGE_HEAD"), head_oid.to_string()).unwrap();
        let status = live_status(&path, false).unwrap();
        assert_eq!(status.branch.pending_op.as_deref(), Some("merge"));
    }

    #[test]
    // porcelain v1 -z 计数覆盖普通、双态、未跟踪、冲突与重命名记录。
    fn count_wsl_git_status_parses_porcelain_v1_z() {
        let stdout = b" M a\0M  b\0MM c\0?? d\0UU e\0A  new\0R  rn\0old\0";
        let summary = count_wsl_git_status(stdout);
        assert_eq!(summary.staged, 4);
        assert_eq!(summary.unstaged, 2);
        assert_eq!(summary.untracked, 1);
        assert_eq!(summary.conflicts, 1);
        assert_eq!(summary.changed, 7);
    }
}
