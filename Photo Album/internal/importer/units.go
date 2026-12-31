package importer

import (
	"path"
	"regexp"
	"sort"
	"strings"
	"time"

	"photo-album/internal/indexer"
	"photo-album/internal/metadata"
	"photo-album/internal/walk"
)

const (
	// Fallback Live Photo pairing guards (when ContentIdentifier is absent):
	// prevents unrelated full-length videos or cross-year filename collisions
	// (e.g. IMG_xxxx rollover) from being mispaired with a still image.
	maxLiveFallbackVideoSize = 30 * 1024 * 1024 // 30 MiB
	maxLiveFallbackTimeDiff  = 24 * time.Hour
)

var (
	// Insta360 naming: VID_20240503_145324_00_001.insv, VID_20240503_145324_10_001.insv,
	// LRV_20240503_145324_11_001.lrv, IMG_20230615_182447_00_003.insp, PRO_VID_...
	instaGroupRe = regexp.MustCompile(`(?i)^(?:(?:PRO_)?(?:VID|IMG)|LRV)_(\d{8}_\d{6})_\d{2}_(\d+)\.(insv|insp|lrv)$`)
	// GoPro MAX naming: GS010042.360, GS020042.360, GL010042.LRV, GS010042.THM
	goproMaxGroupRe = regexp.MustCompile(`(?i)^(G[SL])\d{2}(\d{4})\.(360|lrv|thm)$`)
)

// file is a supported file found in the import or watch directory.
type file struct {
	walk.Entry
	Info metadata.Info
}

func (f *file) name() string { return path.Base(f.Rel) }
func (f *file) dir() string  { return path.Dir(f.Rel) }
func (f *file) ext() string  { return strings.ToLower(path.Ext(f.Rel)) }
func (f *file) stem() string { n := f.name(); return n[:len(n)-len(path.Ext(n))] }

func (f *file) isLiveImage() bool {
	switch f.ext() {
	case ".heic", ".heif", ".jpg", ".jpeg":
		return true
	}
	return false
}

func (f *file) isLiveVideo() bool { return f.ext() == ".mov" }

// unit is a processing unit: a single file, a Live Photo (image, video),
// or an atomic panoramic group (Insta360 / GoPro MAX) kept together without renaming.
type unit struct {
	files   []*file
	live    bool
	panoDir string // "", indexer.InstaDir ("insta"), or indexer.GoProMaxDir ("gopro-max")
}

func entryDir(rel string) string  { return path.Dir(rel) }
func entryName(rel string) string { return path.Base(rel) }
func entryStemLower(rel string) string {
	n := entryName(rel)
	return strings.ToLower(n[:len(n)-len(path.Ext(n))])
}

func instaKey(rel string) (key string, isPrimary bool, ok bool) {
	m := instaGroupRe.FindStringSubmatch(entryName(rel))
	if m == nil {
		return "", false, false
	}
	ext := strings.ToLower(m[3])
	return entryDir(rel) + "/" + m[1] + "_" + m[2], ext == "insv" || ext == "insp", true
}

func goproMaxKey(rel string) (key string, isPrimary bool, ok bool) {
	m := goproMaxGroupRe.FindStringSubmatch(entryName(rel))
	if m == nil {
		return "", false, false
	}
	ext := strings.ToLower(m[3])
	return entryDir(rel) + "/" + m[2], ext == "360", true
}

// dropOrphanSidecars filters out panoramic sidecar files (.lrv/.thm) that do not
// pair with any panoramic primary (.insv/.insp/.360) in the same directory so
// regular camera preview files (e.g. GoPro Hero .LRV/.THM) are ignored without I/O.
func dropOrphanSidecars(entries []walk.Entry) []walk.Entry {
	instaPrimary := map[string]bool{}
	goproPrimary := map[string]bool{}
	goproStemPrimary := map[string]bool{}
	for _, e := range entries {
		switch walk.KindOf(e.Rel) {
		case walk.KindInsta:
			if k, _, ok := instaKey(e.Rel); ok {
				instaPrimary[k] = true
			}
		case walk.KindGoPro360:
			if k, _, ok := goproMaxKey(e.Rel); ok {
				goproPrimary[k] = true
			} else {
				goproStemPrimary[entryDir(e.Rel)+"/"+entryStemLower(e.Rel)] = true
			}
		}
	}
	out := make([]walk.Entry, 0, len(entries))
	for _, e := range entries {
		if !walk.IsPanoSidecar(e.Rel) {
			out = append(out, e)
			continue
		}
		if k, _, ok := instaKey(e.Rel); ok && instaPrimary[k] {
			out = append(out, e)
			continue
		}
		if k, _, ok := goproMaxKey(e.Rel); ok && goproPrimary[k] {
			out = append(out, e)
			continue
		}
		if goproStemPrimary[entryDir(e.Rel)+"/"+entryStemLower(e.Rel)] {
			out = append(out, e)
		}
	}
	return out
}

func fileTime(f *file) time.Time {
	if !f.Info.Taken.IsZero() {
		return f.Info.Taken
	}
	return f.ModTime
}

func withinFallbackTimeWindow(a, b *file) bool {
	ta, tb := fileTime(a), fileTime(b)
	if ta.IsZero() || tb.IsZero() {
		return true
	}
	d := ta.Sub(tb)
	if d < 0 {
		d = -d
	}
	return d <= maxLiveFallbackTimeDiff
}

func panoMemberPriority(f *file) int {
	switch f.ext() {
	case ".insv", ".insp", ".360":
		return 0
	case ".lrv":
		return 1
	case ".thm":
		return 2
	default:
		return 3
	}
}

// buildUnits groups panoramic camera sets (Insta360 / GoPro MAX) and pairs
// Apple Live Photos (ARCHITECTURE §5.6), returning units ordered by the smallest
// relative path of their members. files must be sorted by Rel.
func buildUnits(files []*file) []unit {
	used := make([]bool, len(files))
	skipped := make([]bool, len(files))

	type panoGroup struct {
		dir     string
		members []int
	}
	panoOf := map[int]*panoGroup{}

	registerPano := func(dir string, idxs []int) {
		sort.Slice(idxs, func(a, b int) bool {
			pa, pb := panoMemberPriority(files[idxs[a]]), panoMemberPriority(files[idxs[b]])
			if pa != pb {
				return pa < pb
			}
			return files[idxs[a]].Rel < files[idxs[b]].Rel
		})
		g := &panoGroup{dir: dir, members: idxs}
		for _, idx := range idxs {
			used[idx] = true
			panoOf[idx] = g
		}
	}

	// 0a. Insta360 panoramic groups (.insv/.insp + paired LRV_*_11_*.lrv).
	instaGroups := map[string][]int{}
	instaHasPrimary := map[string]bool{}
	var instaKeys []string
	for i, f := range files {
		kind := walk.KindOf(f.Rel)
		if kind == walk.KindInsta {
			if k, _, ok := instaKey(f.Rel); ok {
				if _, seen := instaGroups[k]; !seen {
					instaKeys = append(instaKeys, k)
				}
				instaGroups[k] = append(instaGroups[k], i)
				instaHasPrimary[k] = true
			} else {
				registerPano(indexer.InstaDir, []int{i})
			}
		} else if kind == walk.KindPanoSidecar {
			if k, _, ok := instaKey(f.Rel); ok {
				if _, seen := instaGroups[k]; !seen {
					instaKeys = append(instaKeys, k)
				}
				instaGroups[k] = append(instaGroups[k], i)
			}
		}
	}
	for _, k := range instaKeys {
		if instaHasPrimary[k] {
			registerPano(indexer.InstaDir, instaGroups[k])
		}
	}

	// 0b. GoPro MAX panoramic groups (GS*.360 chapters + paired GL*.LRV / GS*.THM).
	goproGroups := map[string][]int{}
	goproHasPrimary := map[string]bool{}
	var goproKeys []string
	goproStemGroups := map[string][]int{}
	var goproStemKeys []string
	for i, f := range files {
		if used[i] {
			continue
		}
		kind := walk.KindOf(f.Rel)
		if kind == walk.KindGoPro360 {
			if k, _, ok := goproMaxKey(f.Rel); ok {
				if _, seen := goproGroups[k]; !seen {
					goproKeys = append(goproKeys, k)
				}
				goproGroups[k] = append(goproGroups[k], i)
				goproHasPrimary[k] = true
			} else {
				sk := f.dir() + "/" + strings.ToLower(f.stem())
				if _, seen := goproStemGroups[sk]; !seen {
					goproStemKeys = append(goproStemKeys, sk)
				}
				goproStemGroups[sk] = append(goproStemGroups[sk], i)
			}
		} else if kind == walk.KindPanoSidecar {
			if k, _, ok := goproMaxKey(f.Rel); ok {
				if _, seen := goproGroups[k]; !seen {
					goproKeys = append(goproKeys, k)
				}
				goproGroups[k] = append(goproGroups[k], i)
			}
		}
	}
	for i, f := range files {
		if used[i] || walk.KindOf(f.Rel) != walk.KindPanoSidecar {
			continue
		}
		sk := f.dir() + "/" + strings.ToLower(f.stem())
		if _, ok := goproStemGroups[sk]; ok {
			goproStemGroups[sk] = append(goproStemGroups[sk], i)
		}
	}
	for _, k := range goproKeys {
		if goproHasPrimary[k] {
			registerPano(indexer.GoProMaxDir, goproGroups[k])
		}
	}
	for _, sk := range goproStemKeys {
		registerPano(indexer.GoProMaxDir, goproStemGroups[sk])
	}

	// Any panoramic sidecar (.lrv/.thm) not attached to a panoramic primary is ignored.
	for i, f := range files {
		if !used[i] && walk.IsPanoSidecar(f.Rel) {
			skipped[i] = true
		}
	}

	// 1. Live Photo ContentIdentifier: exactly one image and one video share the ID.
	pairOf := map[int]int{} // image index -> video index
	type idx struct{ img, vid []int }
	byCID := map[string]*idx{}
	for i, f := range files {
		if used[i] || skipped[i] || f.Info.ContentID == "" {
			continue
		}
		g := byCID[f.Info.ContentID]
		if g == nil {
			g = &idx{}
			byCID[f.Info.ContentID] = g
		}
		if f.isLiveImage() {
			g.img = append(g.img, i)
		} else if f.isLiveVideo() {
			g.vid = append(g.vid, i)
		}
	}
	for _, g := range byCID {
		if len(g.img) == 1 && len(g.vid) == 1 {
			pairOf[g.img[0]] = g.vid[0]
			used[g.img[0]], used[g.vid[0]] = true, true
		}
	}

	// 2. Live Photo fallback: same directory, same stem (case-insensitive),
	// exactly one image and one video, no conflicting ContentIdentifiers,
	// video <= 30 MiB, and capture/mod time within 24 hours.
	byStem := map[string]*idx{}
	for i, f := range files {
		if used[i] || skipped[i] || !(f.isLiveImage() || f.isLiveVideo()) {
			continue
		}
		key := f.dir() + "/" + strings.ToLower(f.stem())
		g := byStem[key]
		if g == nil {
			g = &idx{}
			byStem[key] = g
		}
		if f.isLiveImage() {
			g.img = append(g.img, i)
		} else if f.isLiveVideo() {
			g.vid = append(g.vid, i)
		}
	}
	for _, g := range byStem {
		if len(g.img) != 1 || len(g.vid) != 1 {
			continue
		}
		imgF, vidF := files[g.img[0]], files[g.vid[0]]
		a, b := imgF.Info.ContentID, vidF.Info.ContentID
		if a != "" && b != "" && a != b {
			continue
		}
		if vidF.Size > maxLiveFallbackVideoSize || !withinFallbackTimeWindow(imgF, vidF) {
			continue
		}
		pairOf[g.img[0]] = g.vid[0]
		used[g.img[0]], used[g.vid[0]] = true, true
	}

	isVideoOfPair := map[int]bool{}
	videoToImage := map[int]int{}
	for img, vid := range pairOf {
		isVideoOfPair[vid] = true
		videoToImage[vid] = img
	}

	// Emit in path order; a group or pair is emitted at its first member.
	var out []unit
	emitted := map[int]bool{}
	for i := range files {
		if skipped[i] || emitted[i] {
			continue
		}
		if pg, ok := panoOf[i]; ok {
			fs := make([]*file, 0, len(pg.members))
			for _, m := range pg.members {
				fs = append(fs, files[m])
				emitted[m] = true
			}
			out = append(out, unit{files: fs, panoDir: pg.dir})
			continue
		}
		if v, ok := pairOf[i]; ok {
			out = append(out, unit{files: []*file{files[i], files[v]}, live: true})
			emitted[i], emitted[v] = true, true
			continue
		}
		if isVideoOfPair[i] {
			img := videoToImage[i]
			out = append(out, unit{files: []*file{files[img], files[i]}, live: true})
			emitted[i], emitted[img] = true, true
			continue
		}
		out = append(out, unit{files: []*file{files[i]}})
		emitted[i] = true
	}
	return out
}
