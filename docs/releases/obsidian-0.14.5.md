## Keep repository attachments across Mac restarts

- This desktop beta uses the macOS volume UUID for new repository approvals when available. Device numbers can change at restart. DocShelf still checks the directory inode and creation time and rejects replacements.
- If an older attachment stops loading, verify the folder and its index, then use **Attach one repository** to approve that folder again. You can renew it in place without editing the local shelf. DocShelf never transfers an old approval automatically.
- Update DocShelf Web to the matching revision or later before sharing new UUID approvals. Older clients cannot verify them. Other platforms and volumes without a UUID keep device-based checks.
