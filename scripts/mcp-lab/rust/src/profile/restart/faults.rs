//! Expectations for the isolated Windows completion lab. These never
//! select the next request. Store::drive makes that decision.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Trial {
    Normal,
    Lost,
    Rollback,
    LiveLost,
    Unknown,
    BeforePublish,
    AfterPublish,
    Stored,
    Spent,
    RetryLost,
    Expired,
    Audit,
    Restore,
    Revoked,
    Suspended,
    StopAudit,
    StopCommitted,
    StopRetry,
    StopFirst,
    Resume,
    StopSession,
    StopRead,
    LostRead,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Receipt {
    Post204,
    Post403,
    Post503,
    PostLost,
    Get204,
    Get202,
    Get403,
    Get503,
}
impl Receipt {
    pub(super) fn observe(method: Method, reply: Reply) -> Result<()> {
        use Method::*;
        use Receipt::*;
        use Reply::*;
        let received = match (method, reply) {
            (Post, Status(204)) => Post204,
            (Post, Status(403)) => Post403,
            (Post, Status(503)) => Post503,
            (Post, Lost) => PostLost,
            (Get, Status(204)) => Get204,
            (Get, Status(202)) => Get202,
            (Get, Status(403)) => Get403,
            (Get, Status(503)) => Get503,
            _ => return Err("unexpected device reply"),
        };
        send(io::stdout().lock(), &Event::Received(received))
    }
}

impl Trial {
    pub(super) fn hold(self) -> bool {
        matches!(self, Self::Lost | Self::Rollback)
    }
    pub(super) fn restore(self) -> bool {
        matches!(self, Self::Restore | Self::Revoked | Self::Suspended)
    }
    pub(super) fn stop(self) -> Option<(Stage, Point)> {
        match self {
            Self::BeforePublish => Some((Stage::Confirmed, Point::BeforePublish)),
            Self::AfterPublish => Some((Stage::Confirmed, Point::AfterPublish)),
            Self::Stored => Some((Stage::Stored, Point::AfterVerify)),
            Self::Spent => Some((Stage::Spent, Point::AfterVerify)),
            _ => None,
        }
    }
    pub(super) fn creator(self) -> (Outcome, &'static [Receipt]) {
        use Receipt::*;
        use Trial::*;
        match self {
            Lost | Rollback | Stored => (Outcome::Pending, &[]),
            LiveLost => (Outcome::Ready, &[PostLost, Get204]),
            Unknown => (Outcome::Pending, &[PostLost, Get503]),
            Spent => (Outcome::Pending, &[Post503, Get202]),
            RetryLost => (Outcome::Ready, &[Post503, Get202, PostLost, Get204]),
            Expired | StopAudit => (Outcome::Denied, &[Post403]),
            StopCommitted => (Outcome::Denied, &[PostLost, Get403]),
            StopRetry => (Outcome::Denied, &[Post503, Get202, Post403]),
            Audit => (Outcome::Exhausted, &[Post503, Get202, Post503, Get202]),
            _ => (Outcome::Ready, &[Post204]),
        }
    }
    pub(super) fn recovery(self) -> (Stage, Outcome, &'static [Receipt]) {
        use Receipt::*;
        use Trial::*;
        match self {
            Stored => (Stage::Stored, Outcome::Ready, &[Get202, Post204]),
            Rollback => (Stage::Sent, Outcome::Ready, &[Get202, Post204]),
            Lost | Unknown | BeforePublish | Restore => (Stage::Sent, Outcome::Ready, &[Get204]),
            Revoked | Suspended => (Stage::Sent, Outcome::Denied, &[Get403]),
            Expired | StopAudit | StopCommitted | StopRetry => {
                (Stage::Refused, Outcome::Denied, &[])
            }
            Spent => (Stage::Spent, Outcome::Exhausted, &[Get202]),
            Audit => (Stage::Spent, Outcome::Exhausted, &[Get202]),
            Normal | LiveLost | AfterPublish | RetryLost | StopFirst | Resume | StopSession
            | StopRead | LostRead => (Stage::Confirmed, Outcome::Ready, &[]),
        }
    }
}
