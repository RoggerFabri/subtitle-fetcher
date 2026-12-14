package main

import "fmt"

// Each rejected row contributes only its first reason, in filtering order.
type numberedRejections struct {
	release, parent, season, episode, title, fileCount, fileID int
}

func numberedSearchReport(label string, raw, showRejected, accepted int, r numberedRejections) string {
	if raw == showRejected+accepted {
		return fmt.Sprintf("  [%s] raw=%d show-rejected=%d accepted=%d", label, raw, showRejected, accepted)
	}
	return fmt.Sprintf("  [%s] raw=%d show-rejected=%d accepted=%d; rejected: release=%d parent=%d season=%d episode=%d title=%d file-count=%d file-id=%d",
		label, raw, showRejected, accepted, r.release, r.parent, r.season, r.episode, r.title, r.fileCount, r.fileID)
}

// The automatic ranker only considers rows with a usable numeric file ID.
func automaticFileID(files []any) int {
	if len(files) == 0 {
		return 0
	}
	file, _ := files[0].(map[string]any)
	switch number := file["file_id"].(type) {
	case int:
		return max(0, number)
	case float64:
		const intLimit = float64(^uint(0)>>1) + 1
		if number >= 1 && number < intLimit {
			id := int(number)
			if float64(id) == number {
				return id
			}
		}
	}
	return 0
}
