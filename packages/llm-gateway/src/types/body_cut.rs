/// Why the archive has less than the whole of a body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BodyCut {
    /// Longer than what is kept of one intercepted body.
    TooLong,
    /// The memory that intercepted bodies share was used up.
    CaptureFull,
    /// Its JSON would have needed too much memory, so it was kept as text.
    Unparsed,
    /// The memory for bodies that wait for the archive was used up, so it was left out.
    ArchiveFull,
}

impl BodyCut {
    pub const ALL: [Self; 4] = [
        Self::TooLong,
        Self::CaptureFull,
        Self::Unparsed,
        Self::ArchiveFull,
    ];

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::TooLong => "too_long",
            Self::CaptureFull => "capture_full",
            Self::Unparsed => "unparsed",
            Self::ArchiveFull => "archive_full",
        }
    }
}
