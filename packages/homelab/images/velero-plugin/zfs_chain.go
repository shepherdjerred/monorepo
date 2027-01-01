// SPDX-License-Identifier: Apache-2.0
package clouduploader

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
)

// ZFSStream is a durable description of an actual offsite send stream.
// GUID strings preserve all 64 bits in cross-language JSON consumers.
type ZFSStream struct {
	Version  int    `json:"version"`
	Volume   string `json:"volume"`
	Backup   string `json:"backup"`
	Key      string `json:"key"`
	Bytes    int64  `json:"bytes"`
	ToGUID   string `json:"toGuid"`
	FromGUID string `json:"fromGuid"`
	Schedule string `json:"-"` // Carried with restore steps. The v1 manifest has no schedule.
}

func ParseZFSHeader(data []byte) (string, string, error) {
	if len(data) != 312 {
		return "", "", fmt.Errorf("incomplete DRR_BEGIN record")
	}
	var order binary.ByteOrder = binary.LittleEndian
	if order.Uint64(data[8:16]) != 0x2f5bacbac {
		order = binary.BigEndian
		if order.Uint64(data[8:16]) != 0x2f5bacbac {
			return "", "", fmt.Errorf("invalid ZFS stream magic")
		}
	}
	if order.Uint32(data[:4]) != 0 || order.Uint64(data[40:48]) == 0 {
		return "", "", fmt.Errorf("invalid DRR_BEGIN record")
	}
	return fmt.Sprint(order.Uint64(data[40:48])), fmt.Sprint(order.Uint64(data[48:56])), nil
}

func (c *Conn) ReadZFSStream(volume, schedule, backup string) (ZFSStream, error) {
	key := c.GenerateRemoteFileWithSchd(volume, schedule, backup)
	attrs, err := c.bucket.Attributes(c.ctx, key)
	if err != nil {
		return ZFSStream{}, err
	}
	return c.readSizedStream(volume, schedule, backup, key, attrs.Size)
}

func (c *Conn) readSizedStream(volume, schedule, backup, key string, size int64) (ZFSStream, error) {
	var stream ZFSStream
	data, err := c.readHeader(key, 312)
	if err != nil {
		return stream, err
	}
	to, from, err := ParseZFSHeader(data)
	if err != nil {
		return stream, fmt.Errorf("%s: %w", key, err)
	}
	return ZFSStream{
		Version: 1, Volume: volume, Schedule: schedule, Backup: backup, Key: key,
		Bytes: size, ToGUID: to, FromGUID: from,
	}, nil
}

func (c *Conn) PublishZFSStream(volume, schedule, backup string) error {
	if c.SharedZFSWrites(schedule) {
		return c.publishSharedManifest(volume, schedule, backup)
	}
	stream, err := c.ReadZFSStream(volume, schedule, backup)
	if err != nil {
		return err
	}
	return c.writeManifest(stream.Key, stream)
}

func (c *Conn) writeManifest(key string, manifest interface{}) error {
	data, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	if !c.Write(data, key+".chain.json") {
		return fmt.Errorf("failed to publish ZFS chain metadata")
	}
	return nil
}

// ResolveZFSChain follows stream GUIDs rather than positions in a pruned list.
func ResolveZFSChain(streams []ZFSStream, target string) ([]string, error) {
	chain, err := resolveStreams(streams, target)
	if err != nil {
		return nil, err
	}
	return streamNames(chain), nil
}

func streamNames(chain []ZFSStream) []string {
	names := make([]string, len(chain))
	for i, stream := range chain {
		names[i] = stream.Backup
	}
	return names
}

func resolveStreams(streams []ZFSStream, target string) ([]ZFSStream, error) {
	byGUID := map[string]ZFSStream{}
	var root *ZFSStream
	for i := range streams {
		stream := streams[i]
		if _, exists := byGUID[stream.ToGUID]; exists {
			return nil, fmt.Errorf("ambiguous ZFS GUID %s", stream.ToGUID)
		}
		byGUID[stream.ToGUID] = stream
		if stream.Backup == target {
			if root != nil {
				return nil, fmt.Errorf("ambiguous ZFS backup %s", target)
			}
			root = &streams[i]
		}
	}
	if root == nil {
		return nil, fmt.Errorf("ZFS stream %s missing", target)
	}
	chain := []ZFSStream{}
	seen := map[string]bool{}
	current := *root
	for {
		if seen[current.ToGUID] {
			return nil, fmt.Errorf("cyclic ZFS chain at %s", current.Backup)
		}
		seen[current.ToGUID] = true
		chain = append(chain, current)
		if current.FromGUID == "0" {
			break
		}
		parent, exists := byGUID[current.FromGUID]
		if !exists {
			return nil, fmt.Errorf("ZFS chain %s missing parent GUID %s", target, current.FromGUID)
		}
		current = parent
	}
	for left, right := 0, len(chain)-1; left < right; left, right = left+1, right-1 {
		chain[left], chain[right] = chain[right], chain[left]
	}
	return chain, nil
}

func (c *Conn) ZFSChain(volume, schedule, target string) ([]string, error) {
	chain, err := c.ZFSRestoreChain(volume, schedule, target)
	if err != nil {
		return nil, err
	}
	return streamNames(chain), nil
}

// The plugin must download each ancestor from its own schedule's exact key.
func (c *Conn) ZFSRestoreChain(volume, schedule, target string) ([]ZFSStream, error) {
	streams, err := c.recoveryStreams(volume, schedule, target)
	if err != nil {
		return nil, err
	}
	chain, err := resolveStreams(streams, target)
	if err != nil {
		return nil, err
	}
	if chain[len(chain)-1].Schedule != schedule {
		return nil, fmt.Errorf("ZFS stream %s belongs to another schedule", target)
	}
	return chain, nil
}

// Independent legacy chains do not require other cadences to be readable.
// Expand only when this target needs a parent from outside its own schedule.
// GC always inventories the whole family because any child can protect a root.
func (c *Conn) recoveryStreams(volume, schedule, target string) ([]ZFSStream, error) {
	streams, err := c.scheduleStreams(volume, schedule, target)
	if err != nil || !c.SharedZFSFamily(schedule) || len(streams) == 0 {
		return streams, err
	}
	if _, err := resolveStreams(streams, target); err == nil {
		return streams, nil
	}
	for _, member := range sharedSchedules {
		if member == schedule {
			continue
		}
		others, err := c.scheduleStreams(volume, member, target)
		if err != nil {
			return nil, err
		}
		streams = append(streams, others...)
	}
	return streams, nil
}

// PreviousZFSStream rotates by actual ancestry depth, independent of CR TTL.
//
// A family with no completed stream in this location starts with a full: the
// previous backup was written somewhere else, such as a storage location the
// snapshots have since moved from, and an incremental needs its parent where
// it is restored from. A family that has streams but not target still fails.
func (c *Conn) PreviousZFSStream(volume, schedule, target string, incremental uint64) (string, error) {
	streams, err := c.recoveryStreams(volume, schedule, target)
	if err != nil {
		return "", err
	}
	if len(streams) == 0 {
		return "", nil
	}
	chain, err := resolveStreams(streams, target)
	if err != nil {
		return "", err
	}
	if uint64(len(chain)) > incremental {
		return "", nil
	}
	for _, stream := range chain {
		if stream.Schedule != schedule {
			// Shared writes were disabled. Re-establish an independent full.
			return "", nil
		}
	}
	return target, nil
}
