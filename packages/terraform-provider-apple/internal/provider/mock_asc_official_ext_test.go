package provider_test

import (
	"encoding/base64"
	"fmt"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
)

type mockMerchantID struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Name       string `json:"name"`
}

type mockPassTypeID struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Name       string `json:"name"`
}

type mockBetaTester struct {
	ID         string   `json:"id"`
	AppID      string   `json:"appId"`
	Email      string   `json:"email"`
	FirstName  string   `json:"firstName"`
	LastName   string   `json:"lastName"`
	GroupIDs   []string `json:"groupIds"`
	InviteType string   `json:"inviteType"`
	State      string   `json:"state"`
}

type mockBetaAppReviewDetail struct {
	ID                  string `json:"id"`
	AppID               string `json:"appId"`
	ContactFirstName    string `json:"contactFirstName"`
	ContactLastName     string `json:"contactLastName"`
	ContactPhone        string `json:"contactPhone"`
	ContactEmail        string `json:"contactEmail"`
	DemoAccountName     string `json:"demoAccountName"`
	DemoAccountPassword string `json:"demoAccountPassword"`
	DemoAccountRequired bool   `json:"demoAccountRequired"`
	Notes               string `json:"notes"`
}

type mockBetaLicenseAgreement struct {
	ID            string `json:"id"`
	AppID         string `json:"appId"`
	AgreementText string `json:"agreementText"`
}

type mockUser struct {
	ID                  string   `json:"id"`
	Username            string   `json:"username"`
	FirstName           string   `json:"firstName"`
	LastName            string   `json:"lastName"`
	Roles               []string `json:"roles"`
	AllAppsVisible      bool     `json:"allAppsVisible"`
	ProvisioningAllowed bool     `json:"provisioningAllowed"`
	VisibleAppIDs       []string `json:"visibleAppIds"`
}

type mockUserInvitation struct {
	ID                  string   `json:"id"`
	Email               string   `json:"email"`
	FirstName           string   `json:"firstName"`
	LastName            string   `json:"lastName"`
	Roles               []string `json:"roles"`
	AllAppsVisible      bool     `json:"allAppsVisible"`
	ProvisioningAllowed bool     `json:"provisioningAllowed"`
	VisibleAppIDs       []string `json:"visibleAppIds"`
	ExpirationDate      string   `json:"expirationDate"`
}

type mockAgeRating struct {
	ID         string         `json:"id"`
	AppID      string         `json:"appId"`
	Attributes map[string]any `json:"attributes"`
}

type mockAppCategories struct {
	AppInfoID               string `json:"appInfoId"`
	AppID                   string `json:"appId"`
	PrimaryCategory         string `json:"primaryCategory"`
	PrimarySubcategoryOne   string `json:"primarySubcategoryOne"`
	PrimarySubcategoryTwo   string `json:"primarySubcategoryTwo"`
	SecondaryCategory       string `json:"secondaryCategory"`
	SecondarySubcategoryOne string `json:"secondarySubcategoryOne"`
	SecondarySubcategoryTwo string `json:"secondarySubcategoryTwo"`
}

type mockEULA struct {
	ID            string   `json:"id"`
	AppID         string   `json:"appId"`
	AgreementText string   `json:"agreementText"`
	Territories   []string `json:"territories"`
}

type mockAccessibilityDeclaration struct {
	ID                                     string `json:"id"`
	AppID                                  string `json:"appId"`
	DeviceFamily                           string `json:"deviceFamily"`
	State                                  string `json:"state"`
	SupportsAudioDescriptions              *bool  `json:"supportsAudioDescriptions,omitempty"`
	SupportsCaptions                       *bool  `json:"supportsCaptions,omitempty"`
	SupportsDarkInterface                  *bool  `json:"supportsDarkInterface,omitempty"`
	SupportsDifferentiateWithoutColorAlone *bool  `json:"supportsDifferentiateWithoutColorAlone,omitempty"`
	SupportsLargerText                     *bool  `json:"supportsLargerText,omitempty"`
	SupportsReducedMotion                  *bool  `json:"supportsReducedMotion,omitempty"`
	SupportsSufficientContrast             *bool  `json:"supportsSufficientContrast,omitempty"`
	SupportsVoiceControl                   *bool  `json:"supportsVoiceControl,omitempty"`
	SupportsVoiceover                      *bool  `json:"supportsVoiceover,omitempty"`
}

type mockAppAvailability struct {
	ID                        string   `json:"id"`
	AppID                     string   `json:"appId"`
	AvailableInNewTerritories bool     `json:"availableInNewTerritories"`
	Available                 bool     `json:"available"`
	AllTerritories            bool     `json:"allTerritories"`
	Territories               []string `json:"territories"`
}

type mockAppPriceSchedule struct {
	ID            string `json:"id"`
	AppID         string `json:"appId"`
	BaseTerritory string `json:"baseTerritory"`
	Free          bool   `json:"free"`
	Price         string `json:"price"`
	Tier          int64  `json:"tier"`
	PricePointID  string `json:"pricePointId"`
	StartDate     string `json:"startDate"`
}

type mockSubscriptionGroup struct {
	ID            string `json:"id"`
	AppID         string `json:"appId"`
	ReferenceName string `json:"referenceName"`
}

type mockSubscription struct {
	ID                 string `json:"id"`
	GroupID            string `json:"groupId"`
	ProductID          string `json:"productId"`
	ReferenceName      string `json:"referenceName"`
	SubscriptionPeriod string `json:"subscriptionPeriod"`
	GroupLevel         int64  `json:"groupLevel"`
	FamilySharable     bool   `json:"familySharable"`
	ReviewNote         string `json:"reviewNote"`
	State              string `json:"state"`
}

type mockSubscriptionGracePeriod struct {
	ID           string `json:"id"`
	AppID        string `json:"appId"`
	OptIn        bool   `json:"optIn"`
	SandboxOptIn *bool  `json:"sandboxOptIn,omitempty"`
	Duration     string `json:"duration"`
	RenewalType  string `json:"renewalType"`
}

type mockInAppPurchase struct {
	ID             string `json:"id"`
	AppID          string `json:"appId"`
	ProductID      string `json:"productId"`
	Type           string `json:"type"`
	ReferenceName  string `json:"referenceName"`
	FamilySharable bool   `json:"familySharable"`
	ReviewNote     string `json:"reviewNote"`
	State          string `json:"state"`
}

func ensureOfficialExtStateMaps(st *mockASCState) {
	if st.MerchantIDs == nil {
		st.MerchantIDs = make(map[string]*mockMerchantID)
	}
	if st.PassTypeIDs == nil {
		st.PassTypeIDs = make(map[string]*mockPassTypeID)
	}
	if st.BetaTesters == nil {
		st.BetaTesters = make(map[string]*mockBetaTester)
	}
	if st.BetaAppReviewDetails == nil {
		st.BetaAppReviewDetails = make(map[string]*mockBetaAppReviewDetail)
	}
	if st.BetaLicenseAgreements == nil {
		st.BetaLicenseAgreements = make(map[string]*mockBetaLicenseAgreement)
	}
	if st.Users == nil {
		st.Users = make(map[string]*mockUser)
	}
	if st.UserInvitations == nil {
		st.UserInvitations = make(map[string]*mockUserInvitation)
	}
	if st.AgeRatings == nil {
		st.AgeRatings = make(map[string]*mockAgeRating)
	}
	if st.AppCategories == nil {
		st.AppCategories = make(map[string]*mockAppCategories)
	}
	if st.EULAs == nil {
		st.EULAs = make(map[string]*mockEULA)
	}
	if st.AccessibilityDeclarations == nil {
		st.AccessibilityDeclarations = make(map[string]*mockAccessibilityDeclaration)
	}
	if st.AppAvailabilities == nil {
		st.AppAvailabilities = make(map[string]*mockAppAvailability)
	}
	if st.AppPriceSchedules == nil {
		st.AppPriceSchedules = make(map[string]*mockAppPriceSchedule)
	}
	if st.SubscriptionGroups == nil {
		st.SubscriptionGroups = make(map[string]*mockSubscriptionGroup)
	}
	if st.Subscriptions == nil {
		st.Subscriptions = make(map[string]*mockSubscription)
	}
	if st.SubscriptionGracePeriods == nil {
		st.SubscriptionGracePeriods = make(map[string]*mockSubscriptionGracePeriod)
	}
	if st.InAppPurchases == nil {
		st.InAppPurchases = make(map[string]*mockInAppPurchase)
	}
}

func boolPtr(v bool) *bool {
	return &v
}

func deviceEnvelope(dev *mockDevice) map[string]any {
	return map[string]any{
		"id": dev.ID,
		"attributes": map[string]any{
			"name":        dev.Name,
			"udid":        dev.UDID,
			"platform":    dev.Platform,
			"status":      dev.Status,
			"deviceClass": dev.DeviceClass,
			"model":       dev.Model,
		},
	}
}

func handleMockDevices(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing devices subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "list":
		items := make([]map[string]any, 0, len(st.Devices))
		for i := range st.Devices {
			items = append(items, deviceEnvelope(&st.Devices[i]))
		}
		return emitJSON(map[string]any{"data": items}), false
	case "view":
		id := flags.vals["id"]
		for i := range st.Devices {
			if st.Devices[i].ID == id {
				return emitJSON(map[string]any{"data": deviceEnvelope(&st.Devices[i])}), false
			}
		}
		return emitError("404 not found: device " + id), false
	case "register":
		id := st.nextID("dev")
		deviceClass := "IPHONE"
		model := "iPhone16,1"
		if flags.vals["platform"] == "MAC_OS" {
			deviceClass = "MAC"
			model = "Mac15,3"
		}
		dev := mockDevice{
			ID:          id,
			Name:        flags.vals["name"],
			UDID:        flags.vals["udid"],
			Platform:    flags.vals["platform"],
			Status:      "ENABLED",
			DeviceClass: deviceClass,
			Model:       model,
		}
		st.Devices = append(st.Devices, dev)
		return emitJSON(map[string]any{"data": deviceEnvelope(&dev)}), true
	case "update":
		id := flags.vals["id"]
		for i := range st.Devices {
			if st.Devices[i].ID != id {
				continue
			}
			if name := flags.vals["name"]; name != "" {
				st.Devices[i].Name = name
			}
			if status := flags.vals["status"]; status != "" {
				st.Devices[i].Status = status
			}
			return emitJSON(map[string]any{"data": deviceEnvelope(&st.Devices[i])}), true
		}
		return emitError("404 not found: device " + id), false
	default:
		return emitError("unknown devices subcommand: " + args[0]), false
	}
}

func certificateEnvelope(cert *mockCertificate) map[string]any {
	attrs := map[string]any{
		"name":               cert.Name,
		"certificateType":    cert.CertificateType,
		"serialNumber":       cert.SerialNumber,
		"expirationDate":     cert.ExpirationDate,
		"displayName":        cert.DisplayName,
		"certificateContent": cert.CertificateContent,
	}
	if cert.Activated != nil {
		attrs["activated"] = *cert.Activated
	}
	return map[string]any{
		"id":         cert.ID,
		"attributes": attrs,
	}
}

func handleMockCertificates(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing certificates subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "list":
		typeFilter := flags.vals["certificate-type"]
		items := make([]map[string]any, 0, len(st.Certificates))
		for i := range st.Certificates {
			if typeFilter != "" && st.Certificates[i].CertificateType != typeFilter {
				continue
			}
			items = append(items, certificateEnvelope(&st.Certificates[i]))
		}
		return emitJSON(map[string]any{"data": items}), false
	case "view":
		id := flags.vals["id"]
		for i := range st.Certificates {
			if st.Certificates[i].ID == id {
				return emitJSON(map[string]any{"data": certificateEnvelope(&st.Certificates[i])}), false
			}
		}
		return emitError("404 not found: certificate " + id), false
	case "create":
		return handleMockCertificateCreate(st, flags)
	case "export":
		return handleMockCertificateExport(flags), false
	case "update":
		id := flags.vals["id"]
		for i := range st.Certificates {
			if st.Certificates[i].ID != id {
				continue
			}
			if flags.seen["activated"] {
				st.Certificates[i].Activated = boolPtr(flags.bools["activated"])
			}
			return emitJSON(map[string]any{"data": certificateEnvelope(&st.Certificates[i])}), true
		}
		return emitError("404 not found: certificate " + id), false
	case "revoke":
		id := flags.vals["id"]
		for i := range st.Certificates {
			if st.Certificates[i].ID == id {
				st.Certificates = append(st.Certificates[:i], st.Certificates[i+1:]...)
				return emitJSON(map[string]any{}), true
			}
		}
		return emitError("404 not found: certificate " + id), false
	default:
		return emitError("unknown certificates subcommand: " + args[0]), false
	}
}

func handleMockCertificateCreate(st *mockASCState, flags parsedFlags) (int, bool) {
	id := st.nextID("cert")
	cn := flags.vals["common-name"]
	if cn == "" {
		cn = "asc"
	}
	if flags.bools["generate-csr"] {
		keyPath := flags.vals["key-out"]
		if keyPath == "" {
			return emitError("missing --key-out for --generate-csr"), false
		}
		pemKey := "-----BEGIN PRIVATE KEY-----\nMOCK-KEY-" + cn + "-" + id + "\n-----END PRIVATE KEY-----\n"
		if err := os.WriteFile(keyPath, []byte(pemKey), 0o600); err != nil {
			return emitError(fmt.Sprintf("write generated key: %v", err)), false
		}
		if csrOut := flags.vals["csr-out"]; csrOut != "" {
			csr := "-----BEGIN CERTIFICATE REQUEST-----\nMOCK-CSR-" + cn + "\n-----END CERTIFICATE REQUEST-----\n"
			if err := os.WriteFile(csrOut, []byte(csr), 0o600); err != nil {
				return emitError(fmt.Sprintf("write generated csr: %v", err)), false
			}
		}
	} else if csrPath := flags.vals["csr"]; csrPath != "" {
		if _, err := os.ReadFile(csrPath); err != nil {
			return emitError(fmt.Sprintf("read csr file: %v", err)), false
		}
	}

	cert := mockCertificate{
		ID:                 id,
		Name:               "Mock " + flags.vals["certificate-type"],
		CertificateType:    flags.vals["certificate-type"],
		DisplayName:        "Signing: " + cn,
		SerialNumber:       "SER-" + id,
		ExpirationDate:     "2027-06-01T00:00:00Z",
		CertificateContent: base64.StdEncoding.EncodeToString([]byte("MOCK-DER-CERT-" + id)),
		Activated:          boolPtr(true),
		PassTypeID:         flags.vals["pass-type-id"],
		MerchantID:         flags.vals["merchant-id"],
	}
	st.Certificates = append(st.Certificates, cert)
	return emitJSON(map[string]any{"data": certificateEnvelope(&cert)}), true
}

func handleMockCertificateExport(flags parsedFlags) int {
	cerBytes, err := os.ReadFile(flags.vals["certificate"])
	if err != nil {
		return emitError(fmt.Sprintf("read certificate DER: %v", err))
	}
	keyBytes, err := os.ReadFile(flags.vals["private-key"])
	if err != nil {
		return emitError(fmt.Sprintf("read private key: %v", err))
	}
	passBytes, err := os.ReadFile(flags.vals["password-file"])
	if err != nil {
		return emitError(fmt.Sprintf("read password file: %v", err))
	}
	p12Out := flags.vals["p12-out"]
	if p12Out == "" {
		return emitError("missing --p12-out for certificates export")
	}
	payload := fmt.Sprintf(
		"MOCK-P12|enc=%s|pass=%s|cer=%d|key=%d",
		flags.vals["p12-encoding"],
		strings.TrimSpace(string(passBytes)),
		len(cerBytes),
		len(keyBytes),
	)
	if err := os.WriteFile(p12Out, []byte(payload), 0o600); err != nil {
		return emitError(fmt.Sprintf("write p12 output: %v", err))
	}
	return emitJSON(map[string]any{"exported": true})
}

func profileEnvelope(p *mockProfile) map[string]any {
	certRefs := make([]map[string]string, 0, len(p.CertificateIDs))
	for _, cid := range p.CertificateIDs {
		certRefs = append(certRefs, map[string]string{"id": cid, "type": "certificates"})
	}
	devRefs := make([]map[string]string, 0, len(p.DeviceIDs))
	for _, did := range p.DeviceIDs {
		devRefs = append(devRefs, map[string]string{"id": did, "type": "devices"})
	}
	return map[string]any{
		"id": p.ID,
		"attributes": map[string]any{
			"name":           p.Name,
			"profileType":    p.ProfileType,
			"profileState":   p.ProfileState,
			"uuid":           p.UUID,
			"expirationDate": p.ExpirationDate,
			"profileContent": p.ProfileContent,
		},
		"relationships": map[string]any{
			"bundleId": map[string]any{
				"data": map[string]string{"id": p.BundleID, "type": "bundleIds"},
			},
			"certificates": map[string]any{
				"data": certRefs,
			},
			"devices": map[string]any{
				"data": devRefs,
			},
		},
	}
}

func handleMockProfiles(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing profiles subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "list":
		typeFilter := flags.vals["profile-type"]
		items := make([]map[string]any, 0, len(st.Profiles))
		for i := range st.Profiles {
			if typeFilter != "" && st.Profiles[i].ProfileType != typeFilter {
				continue
			}
			items = append(items, profileEnvelope(&st.Profiles[i]))
		}
		return emitJSON(map[string]any{"data": items}), false
	case "view":
		id := flags.vals["id"]
		for i := range st.Profiles {
			if st.Profiles[i].ID == id {
				return emitJSON(map[string]any{"data": profileEnvelope(&st.Profiles[i])}), false
			}
		}
		return emitError("404 not found: profile " + id), false
	case "create":
		id := st.nextID("prof")
		p := mockProfile{
			ID:             id,
			Name:           flags.vals["name"],
			ProfileType:    flags.vals["profile-type"],
			ProfileState:   "ACTIVE",
			UUID:           "uuid-" + id,
			ExpirationDate: "2027-06-01T00:00:00Z",
			BundleID:       flags.vals["bundle"],
			ProfileContent: base64.StdEncoding.EncodeToString([]byte("MOCK-MOBILEPROVISION-" + id)),
			CertificateIDs: splitEvents(flags.vals["certificate"]),
			DeviceIDs:      splitEvents(flags.vals["device"]),
		}
		st.Profiles = append(st.Profiles, p)
		return emitJSON(map[string]any{"data": profileEnvelope(&p)}), true
	case "delete":
		id := flags.vals["id"]
		for i := range st.Profiles {
			if st.Profiles[i].ID == id {
				st.Profiles = append(st.Profiles[:i], st.Profiles[i+1:]...)
				return emitJSON(map[string]any{}), true
			}
		}
		return emitError("404 not found: profile " + id), false
	default:
		return emitError("unknown profiles subcommand: " + args[0]), false
	}
}

func merchantIDEnvelope(m *mockMerchantID) map[string]any {
	return map[string]any{
		"id": m.ID,
		"attributes": map[string]any{
			"identifier": m.Identifier,
			"name":       m.Name,
		},
	}
}

func handleMockMerchantIDs(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing merchant-ids subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		id := flags.vals["merchant-id"]
		m, ok := st.MerchantIDs[id]
		if !ok {
			return emitError("404 not found: merchant id " + id), false
		}
		return emitJSON(map[string]any{"data": merchantIDEnvelope(m)}), false
	case "create":
		id := st.nextID("mid")
		m := &mockMerchantID{
			ID:         id,
			Identifier: flags.vals["identifier"],
			Name:       flags.vals["name"],
		}
		st.MerchantIDs[id] = m
		return emitJSON(map[string]any{"data": merchantIDEnvelope(m)}), true
	case "update":
		id := flags.vals["merchant-id"]
		m, ok := st.MerchantIDs[id]
		if !ok {
			return emitError("404 not found: merchant id " + id), false
		}
		m.Name = flags.vals["name"]
		return emitJSON(map[string]any{"data": merchantIDEnvelope(m)}), true
	case "delete":
		id := flags.vals["merchant-id"]
		if _, ok := st.MerchantIDs[id]; !ok {
			return emitError("404 not found: merchant id " + id), false
		}
		delete(st.MerchantIDs, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown merchant-ids subcommand: " + args[0]), false
	}
}

func passTypeIDEnvelope(p *mockPassTypeID) map[string]any {
	return map[string]any{
		"id": p.ID,
		"attributes": map[string]any{
			"identifier": p.Identifier,
			"name":       p.Name,
		},
	}
}

func handleMockPassTypeIDs(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing pass-type-ids subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		id := flags.vals["pass-type-id"]
		p, ok := st.PassTypeIDs[id]
		if !ok {
			return emitError("404 not found: pass type id " + id), false
		}
		return emitJSON(map[string]any{"data": passTypeIDEnvelope(p)}), false
	case "create":
		id := st.nextID("ptid")
		p := &mockPassTypeID{
			ID:         id,
			Identifier: flags.vals["identifier"],
			Name:       flags.vals["name"],
		}
		st.PassTypeIDs[id] = p
		return emitJSON(map[string]any{"data": passTypeIDEnvelope(p)}), true
	case "update":
		id := flags.vals["pass-type-id"]
		p, ok := st.PassTypeIDs[id]
		if !ok {
			return emitError("404 not found: pass type id " + id), false
		}
		p.Name = flags.vals["name"]
		return emitJSON(map[string]any{"data": passTypeIDEnvelope(p)}), true
	case "delete":
		id := flags.vals["pass-type-id"]
		if _, ok := st.PassTypeIDs[id]; !ok {
			return emitError("404 not found: pass type id " + id), false
		}
		delete(st.PassTypeIDs, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown pass-type-ids subcommand: " + args[0]), false
	}
}

func betaTesterEnvelope(bt *mockBetaTester) map[string]any {
	return map[string]any{
		"id": bt.ID,
		"attributes": map[string]any{
			"email":      bt.Email,
			"firstName":  bt.FirstName,
			"lastName":   bt.LastName,
			"inviteType": bt.InviteType,
			"state":      bt.State,
		},
	}
}

func unionSortedStrings(existing, added []string) []string {
	set := make(map[string]struct{}, len(existing)+len(added))
	for _, s := range existing {
		set[s] = struct{}{}
	}
	for _, s := range added {
		set[s] = struct{}{}
	}
	out := make([]string, 0, len(set))
	for s := range set {
		out = append(out, s)
	}
	sort.Strings(out)
	return out
}

func subtractSortedStrings(existing, removed []string) []string {
	rem := make(map[string]struct{}, len(removed))
	for _, s := range removed {
		rem[s] = struct{}{}
	}
	out := make([]string, 0, len(existing))
	for _, s := range existing {
		if _, drop := rem[s]; !drop {
			out = append(out, s)
		}
	}
	sort.Strings(out)
	return out
}

func handleMockBetaTesters(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing testflight testers subcommand"), false
	}
	if args[0] == "groups" {
		if len(args) < 2 || args[1] != "list" {
			return emitError("unknown testflight testers groups subcommand"), false
		}
		flags := parseMockFlags(args[2:])
		bt, ok := st.BetaTesters[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: beta tester " + flags.vals["id"]), false
		}
		items := make([]map[string]string, 0, len(bt.GroupIDs))
		for _, gid := range bt.GroupIDs {
			items = append(items, map[string]string{"id": gid})
		}
		return emitJSON(map[string]any{"data": items}), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "add":
		id := st.nextID("bt")
		bt := &mockBetaTester{
			ID:         id,
			AppID:      flags.vals["app"],
			Email:      flags.vals["email"],
			FirstName:  flags.vals["first-name"],
			LastName:   flags.vals["last-name"],
			GroupIDs:   unionSortedStrings(nil, splitEvents(flags.vals["group"])),
			InviteType: "EMAIL",
			State:      "INVITED",
		}
		st.BetaTesters[id] = bt
		return emitJSON(map[string]any{"data": betaTesterEnvelope(bt)}), true
	case "view":
		bt, ok := st.BetaTesters[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: beta tester " + flags.vals["id"]), false
		}
		return emitJSON(map[string]any{"data": betaTesterEnvelope(bt)}), false
	case "add-groups":
		bt, ok := st.BetaTesters[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: beta tester " + flags.vals["id"]), false
		}
		bt.GroupIDs = unionSortedStrings(bt.GroupIDs, splitEvents(flags.vals["group"]))
		return emitJSON(map[string]any{}), true
	case "remove-groups":
		bt, ok := st.BetaTesters[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: beta tester " + flags.vals["id"]), false
		}
		bt.GroupIDs = subtractSortedStrings(bt.GroupIDs, splitEvents(flags.vals["group"]))
		return emitJSON(map[string]any{}), true
	case "remove":
		email := flags.vals["email"]
		for id, bt := range st.BetaTesters {
			if strings.EqualFold(bt.Email, email) {
				delete(st.BetaTesters, id)
				return emitJSON(map[string]any{}), true
			}
		}
		return emitError("404 not found: beta tester " + email), false
	default:
		return emitError("unknown testflight testers subcommand: " + args[0]), false
	}
}

func betaAppReviewDetailEnvelope(d *mockBetaAppReviewDetail) map[string]any {
	return map[string]any{
		"id": d.ID,
		"attributes": map[string]any{
			"contactFirstName":    d.ContactFirstName,
			"contactLastName":     d.ContactLastName,
			"contactPhone":        d.ContactPhone,
			"contactEmail":        d.ContactEmail,
			"demoAccountName":     d.DemoAccountName,
			"demoAccountPassword": "",
			"demoAccountRequired": d.DemoAccountRequired,
			"notes":               d.Notes,
		},
	}
}

func handleMockBetaAppReviewDetails(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing testflight review subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		appID := flags.vals["app"]
		d, ok := st.BetaAppReviewDetails[appID]
		if !ok {
			return emitError("404 not found: beta app review detail for app " + appID), false
		}
		return emitJSON(map[string]any{"data": betaAppReviewDetailEnvelope(d)}), false
	case "edit":
		detailID := flags.vals["id"]
		for _, d := range st.BetaAppReviewDetails {
			if d.ID != detailID {
				continue
			}
			if v, ok := flags.vals["contact-first-name"]; ok {
				d.ContactFirstName = v
			}
			if v, ok := flags.vals["contact-last-name"]; ok {
				d.ContactLastName = v
			}
			if v, ok := flags.vals["contact-phone"]; ok {
				d.ContactPhone = v
			}
			if v, ok := flags.vals["contact-email"]; ok {
				d.ContactEmail = v
			}
			if v, ok := flags.vals["demo-account-name"]; ok {
				d.DemoAccountName = v
			}
			if v, ok := flags.vals["demo-account-password"]; ok {
				d.DemoAccountPassword = v
			}
			if flags.seen["demo-account-required"] {
				d.DemoAccountRequired = flags.bools["demo-account-required"]
			}
			if v, ok := flags.vals["notes"]; ok {
				d.Notes = v
			}
			return emitJSON(map[string]any{"data": betaAppReviewDetailEnvelope(d)}), true
		}
		return emitError("404 not found: beta app review detail " + detailID), false
	default:
		return emitError("unknown testflight review subcommand: " + args[0]), false
	}
}

func betaLicenseAgreementEnvelope(a *mockBetaLicenseAgreement) map[string]any {
	return map[string]any{
		"id": a.ID,
		"attributes": map[string]any{
			"agreementText": a.AgreementText,
		},
	}
}

func handleMockBetaLicenseAgreements(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing testflight agreements subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		appID := flags.vals["app"]
		a, ok := st.BetaLicenseAgreements[appID]
		if !ok {
			return emitError("404 not found: beta license agreement for app " + appID), false
		}
		return emitJSON(map[string]any{"data": betaLicenseAgreementEnvelope(a)}), false
	case "edit":
		id := flags.vals["id"]
		for _, a := range st.BetaLicenseAgreements {
			if a.ID != id {
				continue
			}
			a.AgreementText = flags.vals["agreement-text"]
			return emitJSON(map[string]any{"data": betaLicenseAgreementEnvelope(a)}), true
		}
		return emitError("404 not found: beta license agreement " + id), false
	default:
		return emitError("unknown testflight agreements subcommand: " + args[0]), false
	}
}

func appRefList(ids []string) []map[string]string {
	refs := make([]map[string]string, 0, len(ids))
	for _, id := range ids {
		refs = append(refs, map[string]string{"type": "apps", "id": id})
	}
	return refs
}

func userEnvelope(u *mockUser) map[string]any {
	return map[string]any{
		"id": u.ID,
		"attributes": map[string]any{
			"username":            u.Username,
			"firstName":           u.FirstName,
			"lastName":            u.LastName,
			"roles":               u.Roles,
			"allAppsVisible":      u.AllAppsVisible,
			"provisioningAllowed": u.ProvisioningAllowed,
		},
		"relationships": map[string]any{
			"visibleApps": map[string]any{
				"data": appRefList(u.VisibleAppIDs),
			},
		},
	}
}

func userInvitationEnvelope(inv *mockUserInvitation) map[string]any {
	return map[string]any{
		"id": inv.ID,
		"attributes": map[string]any{
			"email":               inv.Email,
			"firstName":           inv.FirstName,
			"lastName":            inv.LastName,
			"roles":               inv.Roles,
			"allAppsVisible":      inv.AllAppsVisible,
			"provisioningAllowed": inv.ProvisioningAllowed,
			"expirationDate":      inv.ExpirationDate,
		},
		"relationships": map[string]any{
			"visibleApps": map[string]any{
				"data": appRefList(inv.VisibleAppIDs),
			},
		},
	}
}

func handleMockUsers(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing users subcommand"), false
	}
	if args[0] == "invites" {
		return handleMockUserInvites(st, args[1:])
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "list":
		email := flags.vals["email"]
		keys := make([]string, 0, len(st.Users))
		for k := range st.Users {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		items := make([]map[string]any, 0, len(keys))
		for _, k := range keys {
			u := st.Users[k]
			if email != "" && !strings.EqualFold(u.Username, email) {
				continue
			}
			items = append(items, userEnvelope(u))
		}
		return emitJSON(map[string]any{"data": items}), false
	case "view":
		id := flags.vals["id"]
		u, ok := st.Users[id]
		if !ok {
			return emitError("404 not found: user " + id), false
		}
		return emitJSON(map[string]any{"data": userEnvelope(u)}), false
	case "update":
		id := flags.vals["id"]
		u, ok := st.Users[id]
		if !ok {
			return emitError("404 not found: user " + id), false
		}
		u.Roles = splitEvents(flags.vals["roles"])
		if flags.seen["visible-app"] {
			u.VisibleAppIDs = splitEvents(flags.vals["visible-app"])
			u.AllAppsVisible = false
		}
		if flags.seen["provisioning-allowed"] {
			u.ProvisioningAllowed = flags.bools["provisioning-allowed"]
		}
		return emitJSON(map[string]any{"data": userEnvelope(u)}), true
	case "delete":
		id := flags.vals["id"]
		if _, ok := st.Users[id]; !ok {
			return emitError("404 not found: user " + id), false
		}
		delete(st.Users, id)
		return emitJSON(map[string]any{}), true
	case "invite":
		id := st.nextID("inv")
		visibleApps := splitEvents(flags.vals["visible-app"])
		allApps := flags.bools["all-apps"]
		inv := &mockUserInvitation{
			ID:                  id,
			Email:               flags.vals["email"],
			FirstName:           flags.vals["first-name"],
			LastName:            flags.vals["last-name"],
			Roles:               splitEvents(flags.vals["roles"]),
			AllAppsVisible:      allApps,
			ProvisioningAllowed: flags.bools["provisioning-allowed"],
			VisibleAppIDs:       visibleApps,
			ExpirationDate:      "2027-01-15T00:00:00Z",
		}
		st.UserInvitations[id] = inv
		return emitJSON(map[string]any{"data": userInvitationEnvelope(inv)}), true
	default:
		return emitError("unknown users subcommand: " + args[0]), false
	}
}

func handleMockUserInvites(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing users invites subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	id := flags.vals["id"]
	switch args[0] {
	case "view":
		inv, ok := st.UserInvitations[id]
		if !ok {
			return emitError("404 not found: user invitation " + id), false
		}
		return emitJSON(map[string]any{"data": userInvitationEnvelope(inv)}), false
	case "revoke":
		if _, ok := st.UserInvitations[id]; !ok {
			return emitError("404 not found: user invitation " + id), false
		}
		delete(st.UserInvitations, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown users invites subcommand: " + args[0]), false
	}
}

func handleMockAgeRating(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing age-rating subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		appID := flags.vals["app"]
		ar, ok := st.AgeRatings[appID]
		if !ok {
			return emitError("404 not found: age rating for app " + appID), false
		}
		return emitJSON(map[string]any{
			"data": map[string]any{
				"id":         ar.ID,
				"attributes": ar.Attributes,
			},
		}), false
	case "edit":
		id := flags.vals["id"]
		for _, ar := range st.AgeRatings {
			if ar.ID != id {
				continue
			}
			if ar.Attributes == nil {
				ar.Attributes = make(map[string]any)
			}
			if flags.bools["all-none"] {
				ar.Attributes = map[string]any{
					"alcoholTobaccoOrDrugUseOrReferences": "NONE",
					"gambling":                            false,
					"violenceRealistic":                   "NONE",
				}
			}
			for k, v := range flags.vals {
				if k == "id" || k == "output" {
					continue
				}
				if v == "true" || v == "false" {
					ar.Attributes[k] = v == "true"
				} else {
					ar.Attributes[k] = v
				}
			}
			return emitJSON(map[string]any{
				"data": map[string]any{
					"id":         ar.ID,
					"attributes": ar.Attributes,
				},
			}), true
		}
		return emitError("404 not found: age rating " + id), false
	default:
		return emitError("unknown age-rating subcommand: " + args[0]), false
	}
}

func categoryRelObj(id string) map[string]any {
	if id == "" {
		return map[string]any{"data": nil}
	}
	return map[string]any{"data": map[string]string{"id": id, "type": "appCategories"}}
}

func appCategoriesEnvelope(c *mockAppCategories) map[string]any {
	return map[string]any{
		"id": c.AppInfoID,
		"relationships": map[string]any{
			"primaryCategory":         categoryRelObj(c.PrimaryCategory),
			"primarySubcategoryOne":   categoryRelObj(c.PrimarySubcategoryOne),
			"primarySubcategoryTwo":   categoryRelObj(c.PrimarySubcategoryTwo),
			"secondaryCategory":       categoryRelObj(c.SecondaryCategory),
			"secondarySubcategoryOne": categoryRelObj(c.SecondarySubcategoryOne),
			"secondarySubcategoryTwo": categoryRelObj(c.SecondarySubcategoryTwo),
		},
	}
}

func handleMockAppsInfoRelationships(st *mockASCState, args []string) int {
	if len(args) == 0 || args[0] != "view" {
		return emitError("unknown apps info relationships subcommand")
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	c, ok := st.AppCategories[appID]
	if !ok {
		return emitError("404 not found: app info categories for app " + appID)
	}
	return emitJSON(map[string]any{"data": appCategoriesEnvelope(c)})
}

func handleMockCategories(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 || args[0] != "set" {
		return emitError("unknown categories subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	c, ok := st.AppCategories[appID]
	if !ok {
		c = &mockAppCategories{
			AppInfoID: st.nextID("appinfo"),
			AppID:     appID,
		}
		st.AppCategories[appID] = c
	}
	c.PrimaryCategory = flags.vals["primary"]
	c.PrimarySubcategoryOne = flags.vals["primary-subcategory-one"]
	c.PrimarySubcategoryTwo = flags.vals["primary-subcategory-two"]
	c.SecondaryCategory = flags.vals["secondary"]
	c.SecondarySubcategoryOne = flags.vals["secondary-subcategory-one"]
	c.SecondarySubcategoryTwo = flags.vals["secondary-subcategory-two"]
	return emitJSON(map[string]any{"data": appCategoriesEnvelope(c)}), true
}

func eulaEnvelope(e *mockEULA) map[string]any {
	terrRefs := make([]map[string]string, 0, len(e.Territories))
	for _, t := range e.Territories {
		terrRefs = append(terrRefs, map[string]string{"id": t, "type": "territories"})
	}
	return map[string]any{
		"id": e.ID,
		"attributes": map[string]any{
			"agreementText": e.AgreementText,
		},
		"relationships": map[string]any{
			"app": map[string]any{
				"data": map[string]string{"id": e.AppID, "type": "apps"},
			},
			"territories": map[string]any{
				"data": terrRefs,
			},
		},
	}
}

func handleMockEULA(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing eula subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		id := flags.vals["id"]
		e, ok := st.EULAs[id]
		if !ok {
			return emitError("404 not found: eula " + id), false
		}
		return emitJSON(map[string]any{"data": eulaEnvelope(e)}), false
	case "create":
		id := st.nextID("eula")
		e := &mockEULA{
			ID:            id,
			AppID:         flags.vals["app"],
			AgreementText: flags.vals["agreement-text"],
			Territories:   splitEvents(flags.vals["territory"]),
		}
		st.EULAs[id] = e
		return emitJSON(map[string]any{"data": eulaEnvelope(e)}), true
	case "update":
		id := flags.vals["id"]
		e, ok := st.EULAs[id]
		if !ok {
			return emitError("404 not found: eula " + id), false
		}
		e.AgreementText = flags.vals["agreement-text"]
		e.Territories = splitEvents(flags.vals["territory"])
		return emitJSON(map[string]any{"data": eulaEnvelope(e)}), true
	case "delete":
		id := flags.vals["id"]
		if _, ok := st.EULAs[id]; !ok {
			return emitError("404 not found: eula " + id), false
		}
		delete(st.EULAs, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown eula subcommand: " + args[0]), false
	}
}

func accessibilityEnvelope(a *mockAccessibilityDeclaration) map[string]any {
	attrs := map[string]any{
		"deviceFamily": a.DeviceFamily,
		"state":        a.State,
	}
	setOptionalBoolAttr := func(key string, ptr *bool) {
		if ptr != nil {
			attrs[key] = *ptr
		}
	}
	setOptionalBoolAttr("supportsAudioDescriptions", a.SupportsAudioDescriptions)
	setOptionalBoolAttr("supportsCaptions", a.SupportsCaptions)
	setOptionalBoolAttr("supportsDarkInterface", a.SupportsDarkInterface)
	setOptionalBoolAttr("supportsDifferentiateWithoutColorAlone", a.SupportsDifferentiateWithoutColorAlone)
	setOptionalBoolAttr("supportsLargerText", a.SupportsLargerText)
	setOptionalBoolAttr("supportsReducedMotion", a.SupportsReducedMotion)
	setOptionalBoolAttr("supportsSufficientContrast", a.SupportsSufficientContrast)
	setOptionalBoolAttr("supportsVoiceControl", a.SupportsVoiceControl)
	setOptionalBoolAttr("supportsVoiceover", a.SupportsVoiceover)

	return map[string]any{
		"id":         a.ID,
		"attributes": attrs,
		"relationships": map[string]any{
			"app": map[string]any{
				"data": map[string]string{"id": a.AppID, "type": "apps"},
			},
		},
	}
}

func applyAccessibilityFlags(a *mockAccessibilityDeclaration, flags parsedFlags) {
	applyFlag := func(name string, dst **bool) {
		if flags.seen[name] {
			*dst = boolPtr(flags.bools[name])
		}
	}
	applyFlag("supports-audio-descriptions", &a.SupportsAudioDescriptions)
	applyFlag("supports-captions", &a.SupportsCaptions)
	applyFlag("supports-dark-interface", &a.SupportsDarkInterface)
	applyFlag("supports-differentiate-without-color-alone", &a.SupportsDifferentiateWithoutColorAlone)
	applyFlag("supports-larger-text", &a.SupportsLargerText)
	applyFlag("supports-reduced-motion", &a.SupportsReducedMotion)
	applyFlag("supports-sufficient-contrast", &a.SupportsSufficientContrast)
	applyFlag("supports-voice-control", &a.SupportsVoiceControl)
	applyFlag("supports-voiceover", &a.SupportsVoiceover)
}

func handleMockAccessibility(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing accessibility subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		id := flags.vals["id"]
		a, ok := st.AccessibilityDeclarations[id]
		if !ok {
			return emitError("404 not found: accessibility declaration " + id), false
		}
		return emitJSON(map[string]any{"data": accessibilityEnvelope(a)}), false
	case "create":
		id := st.nextID("acc")
		a := &mockAccessibilityDeclaration{
			ID:           id,
			AppID:        flags.vals["app"],
			DeviceFamily: flags.vals["device-family"],
			State:        "DRAFT",
		}
		applyAccessibilityFlags(a, flags)
		st.AccessibilityDeclarations[id] = a
		return emitJSON(map[string]any{"data": accessibilityEnvelope(a)}), true
	case "update":
		id := flags.vals["id"]
		a, ok := st.AccessibilityDeclarations[id]
		if !ok {
			return emitError("404 not found: accessibility declaration " + id), false
		}
		if flags.seen["publish"] {
			if flags.bools["publish"] {
				a.State = "PUBLISHED"
			} else {
				a.State = "DRAFT"
			}
		}
		applyAccessibilityFlags(a, flags)
		return emitJSON(map[string]any{"data": accessibilityEnvelope(a)}), true
	case "delete":
		id := flags.vals["id"]
		if _, ok := st.AccessibilityDeclarations[id]; !ok {
			return emitError("404 not found: accessibility declaration " + id), false
		}
		delete(st.AccessibilityDeclarations, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown accessibility subcommand: " + args[0]), false
	}
}

func handleMockPricing(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing pricing subcommand"), false
	}
	switch args[0] {
	case "availability":
		return handleMockPricingAvailability(st, args[1:])
	case "schedule":
		return handleMockPricingSchedule(st, args[1:])
	default:
		return emitError("unknown pricing subcommand: " + args[0]), false
	}
}

func appAvailabilityEnvelope(a *mockAppAvailability) map[string]any {
	return map[string]any{
		"id": a.ID,
		"attributes": map[string]any{
			"availableInNewTerritories": a.AvailableInNewTerritories,
		},
	}
}

func handleMockPricingAvailability(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing pricing availability subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	switch args[0] {
	case "view":
		a, ok := st.AppAvailabilities[appID]
		if !ok {
			return emitError("404 not found: app availability for app " + appID), false
		}
		return emitJSON(map[string]any{"data": appAvailabilityEnvelope(a)}), false
	case "create":
		a, ok := st.AppAvailabilities[appID]
		if !ok {
			a = &mockAppAvailability{
				ID:    st.nextID("avail"),
				AppID: appID,
			}
			st.AppAvailabilities[appID] = a
		}
		a.AvailableInNewTerritories = flags.bools["available-in-new-territories"]
		a.Available = flags.bools["available"]
		a.AllTerritories = flags.bools["all-territories"]
		a.Territories = splitEvents(flags.vals["territory"])
		return emitJSON(map[string]any{"data": appAvailabilityEnvelope(a)}), true
	case "edit":
		a, ok := st.AppAvailabilities[appID]
		if !ok {
			return emitError("404 not found: app availability for app " + appID), false
		}
		a.Available = flags.bools["available"]
		a.AllTerritories = flags.bools["all-territories"]
		a.Territories = splitEvents(flags.vals["territory"])
		return emitJSON(map[string]any{"data": appAvailabilityEnvelope(a)}), true
	default:
		return emitError("unknown pricing availability subcommand: " + args[0]), false
	}
}

func appPriceScheduleEnvelope(s *mockAppPriceSchedule) map[string]any {
	return map[string]any{
		"id": s.ID,
		"relationships": map[string]any{
			"baseTerritory": map[string]any{
				"data": map[string]string{"id": s.BaseTerritory, "type": "territories"},
			},
		},
	}
}

func handleMockPricingSchedule(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing pricing schedule subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	switch args[0] {
	case "view":
		s, ok := st.AppPriceSchedules[appID]
		if !ok {
			return emitError("404 not found: app price schedule for app " + appID), false
		}
		return emitJSON(map[string]any{"data": appPriceScheduleEnvelope(s)}), false
	case "create":
		s, ok := st.AppPriceSchedules[appID]
		if !ok {
			s = &mockAppPriceSchedule{
				ID:    st.nextID("ps"),
				AppID: appID,
			}
			st.AppPriceSchedules[appID] = s
		}
		s.BaseTerritory = flags.vals["base-territory"]
		s.Free = flags.bools["free"]
		s.Price = flags.vals["price"]
		s.Tier = 0
		if rawTier, hasTier := flags.vals["tier"]; hasTier && rawTier != "" {
			s.Tier, _ = strconv.ParseInt(rawTier, 10, 64)
		}
		s.PricePointID = flags.vals["price-point"]
		s.StartDate = flags.vals["start-date"]
		return emitJSON(map[string]any{"data": appPriceScheduleEnvelope(s)}), true
	default:
		return emitError("unknown pricing schedule subcommand: " + args[0]), false
	}
}

func subscriptionGroupEnvelope(g *mockSubscriptionGroup) map[string]any {
	return map[string]any{
		"id": g.ID,
		"attributes": map[string]any{
			"referenceName": g.ReferenceName,
		},
	}
}

func subscriptionEnvelope(s *mockSubscription) map[string]any {
	return map[string]any{
		"id": s.ID,
		"attributes": map[string]any{
			"name":               s.ReferenceName,
			"productId":          s.ProductID,
			"subscriptionPeriod": s.SubscriptionPeriod,
			"groupLevel":         s.GroupLevel,
			"familySharable":     s.FamilySharable,
			"reviewNote":         s.ReviewNote,
			"state":              s.State,
		},
	}
}

func gracePeriodEnvelope(gp *mockSubscriptionGracePeriod) map[string]any {
	attrs := map[string]any{
		"optIn":       gp.OptIn,
		"duration":    gp.Duration,
		"renewalType": gp.RenewalType,
	}
	if gp.SandboxOptIn != nil {
		attrs["sandboxOptIn"] = *gp.SandboxOptIn
	}
	return map[string]any{
		"id":         gp.ID,
		"attributes": attrs,
	}
}

func handleMockAppsSubscriptionGracePeriod(st *mockASCState, args []string) int {
	if len(args) == 0 || args[0] != "view" {
		return emitError("unknown apps subscription-grace-period subcommand")
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	gp, ok := st.SubscriptionGracePeriods[appID]
	if !ok {
		return emitError("404 not found: subscription grace period for app " + appID)
	}
	return emitJSON(map[string]any{"data": gracePeriodEnvelope(gp)})
}

func handleMockSubscriptions(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing subscriptions subcommand"), false
	}
	switch args[0] {
	case "groups":
		return handleMockSubscriptionGroups(st, args[1:])
	case "grace-periods":
		return handleMockSubscriptionGracePeriods(st, args[1:])
	default:
		return handleMockSubscriptionItems(st, args)
	}
}

func handleMockSubscriptionGroups(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing subscriptions groups subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		id := flags.vals["id"]
		g, ok := st.SubscriptionGroups[id]
		if !ok {
			return emitError("404 not found: subscription group " + id), false
		}
		return emitJSON(map[string]any{"data": subscriptionGroupEnvelope(g)}), false
	case "create":
		id := st.nextID("sg")
		g := &mockSubscriptionGroup{
			ID:            id,
			AppID:         flags.vals["app"],
			ReferenceName: flags.vals["reference-name"],
		}
		st.SubscriptionGroups[id] = g
		return emitJSON(map[string]any{"data": subscriptionGroupEnvelope(g)}), true
	case "update":
		id := flags.vals["id"]
		g, ok := st.SubscriptionGroups[id]
		if !ok {
			return emitError("404 not found: subscription group " + id), false
		}
		g.ReferenceName = flags.vals["reference-name"]
		return emitJSON(map[string]any{"data": subscriptionGroupEnvelope(g)}), true
	case "delete":
		id := flags.vals["id"]
		if _, ok := st.SubscriptionGroups[id]; !ok {
			return emitError("404 not found: subscription group " + id), false
		}
		delete(st.SubscriptionGroups, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown subscriptions groups subcommand: " + args[0]), false
	}
}

func handleMockSubscriptionGracePeriods(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 || args[0] != "update" {
		return emitError("unknown subscriptions grace-periods subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	id := flags.vals["id"]
	for _, gp := range st.SubscriptionGracePeriods {
		if gp.ID != id {
			continue
		}
		if flags.seen["opt-in"] {
			gp.OptIn = flags.bools["opt-in"]
		}
		if flags.seen["sandbox-opt-in"] {
			gp.SandboxOptIn = boolPtr(flags.bools["sandbox-opt-in"])
		}
		if d := flags.vals["duration"]; d != "" {
			gp.Duration = d
		}
		if rt := flags.vals["renewal-type"]; rt != "" {
			gp.RenewalType = rt
		}
		return emitJSON(map[string]any{"data": gracePeriodEnvelope(gp)}), true
	}
	return emitError("404 not found: subscription grace period " + id), false
}

func handleMockSubscriptionItems(st *mockASCState, args []string) (int, bool) {
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		id := flags.vals["id"]
		s, ok := st.Subscriptions[id]
		if !ok {
			return emitError("404 not found: subscription " + id), false
		}
		return emitJSON(map[string]any{"data": subscriptionEnvelope(s)}), false
	case "create":
		id := st.nextID("sub")
		var level int64
		if raw := flags.vals["group-level"]; raw != "" {
			level, _ = strconv.ParseInt(raw, 10, 64)
		}
		s := &mockSubscription{
			ID:                 id,
			GroupID:            flags.vals["group-id"],
			ProductID:          flags.vals["product-id"],
			ReferenceName:      flags.vals["reference-name"],
			SubscriptionPeriod: flags.vals["subscription-period"],
			GroupLevel:         level,
			FamilySharable:     flags.bools["family-sharable"],
			ReviewNote:         flags.vals["review-note"],
			State:              "MISSING_METADATA",
		}
		st.Subscriptions[id] = s
		return emitJSON(map[string]any{"data": subscriptionEnvelope(s)}), true
	case "update":
		id := flags.vals["id"]
		s, ok := st.Subscriptions[id]
		if !ok {
			return emitError("404 not found: subscription " + id), false
		}
		s.ReferenceName = flags.vals["reference-name"]
		s.SubscriptionPeriod = flags.vals["subscription-period"]
		if raw := flags.vals["group-level"]; raw != "" {
			s.GroupLevel, _ = strconv.ParseInt(raw, 10, 64)
		}
		if flags.bools["family-sharable"] {
			s.FamilySharable = true
		}
		if note, hasNote := flags.vals["review-note"]; hasNote {
			s.ReviewNote = note
		}
		return emitJSON(map[string]any{"data": subscriptionEnvelope(s)}), true
	case "delete":
		id := flags.vals["id"]
		if _, ok := st.Subscriptions[id]; !ok {
			return emitError("404 not found: subscription " + id), false
		}
		delete(st.Subscriptions, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown subscriptions subcommand: " + args[0]), false
	}
}

func iapEnvelope(i *mockInAppPurchase) map[string]any {
	return map[string]any{
		"id": i.ID,
		"attributes": map[string]any{
			"name":              i.ReferenceName,
			"productId":         i.ProductID,
			"inAppPurchaseType": i.Type,
			"familySharable":    i.FamilySharable,
			"reviewNote":        i.ReviewNote,
			"state":             i.State,
		},
	}
}

func handleMockIAP(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing iap subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		id := flags.vals["id"]
		i, ok := st.InAppPurchases[id]
		if !ok {
			return emitError("404 not found: in-app purchase " + id), false
		}
		return emitJSON(map[string]any{"data": iapEnvelope(i)}), false
	case "create":
		id := st.nextID("iap")
		i := &mockInAppPurchase{
			ID:             id,
			AppID:          flags.vals["app"],
			ProductID:      flags.vals["product-id"],
			Type:           flags.vals["type"],
			ReferenceName:  flags.vals["ref-name"],
			FamilySharable: flags.bools["family-sharable"],
			ReviewNote:     flags.vals["review-note"],
			State:          "MISSING_METADATA",
		}
		st.InAppPurchases[id] = i
		return emitJSON(map[string]any{"data": iapEnvelope(i)}), true
	case "update":
		id := flags.vals["id"]
		i, ok := st.InAppPurchases[id]
		if !ok {
			return emitError("404 not found: in-app purchase " + id), false
		}
		i.ReferenceName = flags.vals["ref-name"]
		if flags.bools["family-sharable"] {
			i.FamilySharable = true
		}
		if note, hasNote := flags.vals["review-note"]; hasNote {
			i.ReviewNote = note
		}
		return emitJSON(map[string]any{"data": iapEnvelope(i)}), true
	case "delete":
		id := flags.vals["id"]
		if _, ok := st.InAppPurchases[id]; !ok {
			return emitError("404 not found: in-app purchase " + id), false
		}
		delete(st.InAppPurchases, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown iap subcommand: " + args[0]), false
	}
}

func findMockDevice(devices []mockDevice, id string) (*mockDevice, bool) {
	idx := slices.IndexFunc(devices, func(d mockDevice) bool { return d.ID == id })
	if idx < 0 {
		return nil, false
	}
	return &devices[idx], true
}

func findMockCertificate(certs []mockCertificate, id string) (*mockCertificate, bool) {
	idx := slices.IndexFunc(certs, func(c mockCertificate) bool { return c.ID == id })
	if idx < 0 {
		return nil, false
	}
	return &certs[idx], true
}

func findMockProfile(profiles []mockProfile, id string) (*mockProfile, bool) {
	idx := slices.IndexFunc(profiles, func(p mockProfile) bool { return p.ID == id })
	if idx < 0 {
		return nil, false
	}
	return &profiles[idx], true
}
