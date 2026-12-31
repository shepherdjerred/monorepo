package ascrunner

type portalAuthKeyRaw struct {
	ID                  string   `json:"id"`
	KeyID               string   `json:"keyId"`
	KeyIDSnake          string   `json:"key_id"`
	Name                string   `json:"name"`
	KeyName             string   `json:"keyName"`
	BundleID            string   `json:"bundleId"`
	BundleIDSnake       string   `json:"bundle_id"`
	BundleIDs           []string `json:"bundleIds"`
	ConfiguredBundleIDs []string `json:"configuredBundleIds"`
	CanDownload         *bool    `json:"canDownload"`
	CanDownloadSnake    *bool    `json:"can_download"`
	Services            []struct {
		BundleID    string   `json:"bundleId"`
		BundleIDs   []string `json:"bundleIds"`
		Identifiers []string `json:"identifiers"`
	} `json:"services"`
}

func (r *portalAuthKeyRaw) toPortalAuthKey() PortalAuthKey {
	bundleID := firstNonEmpty(r.BundleID, r.BundleIDSnake)
	if bundleID == "" {
		bundleID = firstBundleIDFromRaw(r)
	}
	canDownload := false
	if r.CanDownload != nil {
		canDownload = *r.CanDownload
	} else if r.CanDownloadSnake != nil {
		canDownload = *r.CanDownloadSnake
	}
	return PortalAuthKey{
		ID:          firstNonEmpty(r.ID, r.KeyID, r.KeyIDSnake),
		Name:        firstNonEmpty(r.Name, r.KeyName),
		BundleID:    bundleID,
		CanDownload: canDownload,
	}
}

func firstBundleIDFromRaw(r *portalAuthKeyRaw) string {
	if len(r.BundleIDs) > 0 {
		return r.BundleIDs[0]
	}
	if len(r.ConfiguredBundleIDs) > 0 {
		return r.ConfiguredBundleIDs[0]
	}
	for _, svc := range r.Services {
		if svc.BundleID != "" {
			return svc.BundleID
		}
		if len(svc.BundleIDs) > 0 {
			return svc.BundleIDs[0]
		}
		if len(svc.Identifiers) > 0 {
			return svc.Identifiers[0]
		}
	}
	return ""
}

type portalAuthKeyEnvelope struct {
	portalAuthKeyRaw
	Key  *portalAuthKeyRaw  `json:"key"`
	Keys []portalAuthKeyRaw `json:"keys"`
	Data *struct {
		ID         string           `json:"id"`
		Attributes portalAuthKeyRaw `json:"attributes"`
	} `json:"data"`
}

func (e *portalAuthKeyEnvelope) findPortalAuthKey(id string) PortalAuthKey {
	for i := range e.Keys {
		if key := e.Keys[i].toPortalAuthKey(); key.ID == id {
			return key
		}
	}
	if key := e.toPortalAuthKey(); key.ID == id {
		return key
	}
	return PortalAuthKey{}
}

func (e *portalAuthKeyEnvelope) toPortalAuthKey() PortalAuthKey {
	if e.Key != nil {
		return e.Key.toPortalAuthKey()
	}
	if e.Data != nil {
		out := e.Data.Attributes.toPortalAuthKey()
		if out.ID == "" {
			out.ID = e.Data.ID
		}
		return out
	}
	return e.portalAuthKeyRaw.toPortalAuthKey()
}
