package ascrunner

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// DeviceDetail represents a registered App Store Connect device.
type DeviceDetail struct {
	ID          string
	Name        string
	UDID        string
	Platform    string
	Status      string
	DeviceClass string
	Model       string
}

type deviceResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Name        string `json:"name"`
		UDID        string `json:"udid"`
		Platform    string `json:"platform"`
		Status      string `json:"status"`
		DeviceClass string `json:"deviceClass"`
		Model       string `json:"model"`
	} `json:"attributes"`
}

func (r *deviceResource) toDeviceDetail() DeviceDetail {
	return DeviceDetail{
		ID:          r.ID,
		Name:        r.Attributes.Name,
		UDID:        r.Attributes.UDID,
		Platform:    r.Attributes.Platform,
		Status:      r.Attributes.Status,
		DeviceClass: r.Attributes.DeviceClass,
		Model:       r.Attributes.Model,
	}
}

// GetDevice fetches one registered device by ID.
func (c *Client) GetDevice(ctx context.Context, id string) (*DeviceDetail, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data deviceResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"devices", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: device %q", ErrNotFound, id)
	}
	d := resp.Data.toDeviceDetail()
	return &d, nil
}

// RegisterDevice registers a new Apple test device.
func (c *Client) RegisterDevice(ctx context.Context, name, udid, platform string) (*DeviceDetail, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"devices", "register",
		"--name", name,
		"--udid", udid,
		"--platform", platform,
		"--output", "json",
	}
	var resp struct {
		Data deviceResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	d := resp.Data.toDeviceDetail()
	return &d, nil
}

// UpdateDevice updates a registered device's name and/or status.
func (c *Client) UpdateDevice(ctx context.Context, id, name, status string) (*DeviceDetail, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{"devices", "update", "--id", id}
	args = appendOptionalFlag(args, "--name", name)
	args = appendOptionalFlag(args, "--status", status)
	args = append(args, "--output", "json")

	var resp struct {
		Data deviceResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	d := resp.Data.toDeviceDetail()
	return &d, nil
}

// CertificateDetail represents an App Store Connect signing certificate.
type CertificateDetail struct {
	ID                 string
	Name               string
	CertificateType    string
	DisplayName        string
	SerialNumber       string
	ExpirationDate     string
	CertificateContent string
	Activated          *bool
	PrivateKeyPEM      string
	P12Base64          string
}

// CertificateCreateInput defines inputs for creating a signing certificate.
type CertificateCreateInput struct {
	CertificateType string
	CSRContent      string
	CommonName      string
	PassTypeID      string
	MerchantID      string
	P12Password     string
	P12Encoding     string
}

type certificateResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Name               string `json:"name"`
		CertificateType    string `json:"certificateType"`
		DisplayName        string `json:"displayName"`
		SerialNumber       string `json:"serialNumber"`
		ExpirationDate     string `json:"expirationDate"`
		CertificateContent string `json:"certificateContent"`
		Activated          *bool  `json:"activated"`
	} `json:"attributes"`
}

func (r *certificateResource) toCertificateDetail() CertificateDetail {
	return CertificateDetail{
		ID:                 r.ID,
		Name:               r.Attributes.Name,
		CertificateType:    r.Attributes.CertificateType,
		DisplayName:        r.Attributes.DisplayName,
		SerialNumber:       r.Attributes.SerialNumber,
		ExpirationDate:     r.Attributes.ExpirationDate,
		CertificateContent: r.Attributes.CertificateContent,
		Activated:          r.Attributes.Activated,
	}
}

// GetCertificate fetches one signing certificate by ID.
func (c *Client) GetCertificate(ctx context.Context, id string) (*CertificateDetail, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data certificateResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"certificates", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: certificate %q", ErrNotFound, id)
	}
	cert := resp.Data.toCertificateDetail()
	return &cert, nil
}

// CreateCertificate creates a signing certificate, optionally generating a CSR/key
// pair and exporting a password-protected PKCS#12 archive in an ephemeral directory.
func (c *Client) CreateCertificate(ctx context.Context, in *CertificateCreateInput) (*CertificateDetail, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}

	tmpDir, err := os.MkdirTemp("", "tf-apple-cert-*")
	if err != nil {
		return nil, fmt.Errorf("create certificate temp dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	root, err := os.OpenRoot(tmpDir)
	if err != nil {
		return nil, fmt.Errorf("open certificate temp dir root: %w", err)
	}
	defer func() { _ = root.Close() }()

	args, generated, err := prepareCertificateCreateArgs(root, tmpDir, in)
	if err != nil {
		return nil, err
	}

	var resp struct {
		Data certificateResource `json:"data"`
	}
	if runErr := c.RunJSON(ctx, args, &resp, in.CSRContent); runErr != nil {
		return nil, runErr
	}

	cert := resp.Data.toCertificateDetail()
	if !generated {
		return &cert, nil
	}

	keyBytes, err := root.ReadFile("cert.key")
	if err != nil {
		return nil, fmt.Errorf("read generated private key: %w", err)
	}
	cert.PrivateKeyPEM = string(keyBytes)

	if in.P12Password != "" {
		p12Base64, err := c.exportCertificateP12(ctx, root, tmpDir, cert.CertificateContent, in.P12Password, in.P12Encoding)
		if err != nil {
			return nil, err
		}
		cert.P12Base64 = p12Base64
	}

	return &cert, nil
}

func prepareCertificateCreateArgs(
	root *os.Root,
	tmpDir string,
	in *CertificateCreateInput,
) (args []string, generated bool, err error) {
	args = []string{"certificates", "create", "--certificate-type", in.CertificateType}
	args = appendOptionalFlag(args, "--pass-type-id", in.PassTypeID)
	args = appendOptionalFlag(args, "--merchant-id", in.MerchantID)

	csrPath := filepath.Join(tmpDir, "cert.csr")
	if in.CSRContent != "" {
		if err := root.WriteFile("cert.csr", []byte(in.CSRContent), 0o600); err != nil {
			return nil, false, fmt.Errorf("write ephemeral CSR: %w", err)
		}
		args = append(args, "--csr", csrPath, "--output", "json")
		return args, false, nil
	}

	commonName := in.CommonName
	if commonName == "" {
		commonName = "asc"
	}
	keyPath := filepath.Join(tmpDir, "cert.key")
	args = append(args,
		"--generate-csr",
		"--key-out", keyPath,
		"--csr-out", csrPath,
		"--common-name", commonName,
		"--output", "json",
	)
	return args, true, nil
}

func (c *Client) exportCertificateP12(
	ctx context.Context,
	root *os.Root,
	tmpDir, certContent, password, encoding string,
) (string, error) {
	if strings.TrimSpace(certContent) == "" {
		return "", errors.New("certificate response missing certificateContent required for PKCS#12 export")
	}

	derBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(certContent))
	if err != nil {
		return "", fmt.Errorf("decode certificateContent base64: %w", err)
	}
	if writeErr := root.WriteFile("cert.cer", derBytes, 0o600); writeErr != nil {
		return "", fmt.Errorf("write ephemeral certificate DER: %w", writeErr)
	}
	if writeErr := root.WriteFile("p12.pass", []byte(password), 0o600); writeErr != nil {
		return "", fmt.Errorf("write ephemeral PKCS#12 password: %w", writeErr)
	}

	if encoding == "" {
		encoding = "legacy"
	}
	exportArgs := []string{
		"certificates", "export",
		"--certificate", filepath.Join(tmpDir, "cert.cer"),
		"--private-key", filepath.Join(tmpDir, "cert.key"),
		"--password-file", filepath.Join(tmpDir, "p12.pass"),
		"--p12-out", filepath.Join(tmpDir, "out.p12"),
		"--p12-encoding", encoding,
		"--confirm",
		"--force",
		"--output", "json",
	}
	if _, runErr := c.Run(ctx, exportArgs, password); runErr != nil {
		return "", runErr
	}

	p12Bytes, err := root.ReadFile("out.p12")
	if err != nil {
		return "", fmt.Errorf("read exported PKCS#12 bundle: %w", err)
	}
	return base64.StdEncoding.EncodeToString(p12Bytes), nil
}

// UpdateCertificate updates a signing certificate's activation state.
func (c *Client) UpdateCertificate(ctx context.Context, id string, activated bool) (*CertificateDetail, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"certificates", "update",
		"--id", id,
		"--activated", strconv.FormatBool(activated),
		"--output", "json",
	}
	var resp struct {
		Data certificateResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	cert := resp.Data.toCertificateDetail()
	return &cert, nil
}

// RevokeCertificate revokes a signing certificate by ID.
func (c *Client) RevokeCertificate(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"certificates", "revoke", "--id", id, "--confirm", "--output", "json"})
	return err
}

// ProfileDetail represents an App Store Connect provisioning profile and its relationships.
type ProfileDetail struct {
	ID             string
	Name           string
	ProfileType    string
	ProfileState   string
	UUID           string
	ExpirationDate string
	ProfileContent string
	BundleID       string
	CertificateIDs []string
	DeviceIDs      []string
}

// ProfileCreateInput defines inputs for creating a provisioning profile.
type ProfileCreateInput struct {
	Name           string
	ProfileType    string
	BundleID       string
	CertificateIDs []string
	DeviceIDs      []string
}

type resourceRef struct {
	ID   string `json:"id"`
	Type string `json:"type"`
}

type profileResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Name           string `json:"name"`
		ProfileType    string `json:"profileType"`
		ProfileState   string `json:"profileState"`
		UUID           string `json:"uuid"`
		ExpirationDate string `json:"expirationDate"`
		ProfileContent string `json:"profileContent"`
	} `json:"attributes"`
	Relationships struct {
		BundleID struct {
			Data *resourceRef `json:"data"`
		} `json:"bundleId"`
		Certificates struct {
			Data []resourceRef `json:"data"`
		} `json:"certificates"`
		Devices struct {
			Data []resourceRef `json:"data"`
		} `json:"devices"`
	} `json:"relationships"`
}

func (r *profileResource) toProfileDetail(included []resourceRef) ProfileDetail {
	bundleID := ""
	if r.Relationships.BundleID.Data != nil {
		bundleID = r.Relationships.BundleID.Data.ID
	}
	certIDs := extractRefIDs(r.Relationships.Certificates.Data)
	deviceIDs := extractRefIDs(r.Relationships.Devices.Data)

	if bundleID == "" {
		bundleID = firstIncludedID(included, "bundleIds")
	}
	if len(certIDs) == 0 {
		certIDs = includedIDsByType(included, "certificates")
	}
	if len(deviceIDs) == 0 {
		deviceIDs = includedIDsByType(included, "devices")
	}

	return ProfileDetail{
		ID:             r.ID,
		Name:           r.Attributes.Name,
		ProfileType:    r.Attributes.ProfileType,
		ProfileState:   r.Attributes.ProfileState,
		UUID:           r.Attributes.UUID,
		ExpirationDate: r.Attributes.ExpirationDate,
		ProfileContent: r.Attributes.ProfileContent,
		BundleID:       bundleID,
		CertificateIDs: certIDs,
		DeviceIDs:      deviceIDs,
	}
}

func extractRefIDs(refs []resourceRef) []string {
	if len(refs) == 0 {
		return nil
	}
	ids := make([]string, 0, len(refs))
	for _, ref := range refs {
		if ref.ID != "" {
			ids = append(ids, ref.ID)
		}
	}
	slices.Sort(ids)
	return ids
}

func firstIncludedID(included []resourceRef, resourceType string) string {
	for _, item := range included {
		if item.Type == resourceType && item.ID != "" {
			return item.ID
		}
	}
	return ""
}

func includedIDsByType(included []resourceRef, resourceType string) []string {
	var ids []string
	for _, item := range included {
		if item.Type == resourceType && item.ID != "" {
			ids = append(ids, item.ID)
		}
	}
	slices.Sort(ids)
	return ids
}

// GetProfile fetches one provisioning profile by ID along with related resource IDs.
func (c *Client) GetProfile(ctx context.Context, id string) (*ProfileDetail, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data     profileResource `json:"data"`
		Included []resourceRef   `json:"included"`
	}
	args := []string{
		"profiles", "view",
		"--id", id,
		"--include", "bundleId,certificates,devices",
		"--output", "json",
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: profile %q", ErrNotFound, id)
	}
	p := resp.Data.toProfileDetail(resp.Included)
	return &p, nil
}

// CreateProfile creates a new provisioning profile.
func (c *Client) CreateProfile(ctx context.Context, in *ProfileCreateInput) (*ProfileDetail, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	certs := slices.Clone(in.CertificateIDs)
	slices.Sort(certs)

	args := []string{
		"profiles", "create",
		"--name", in.Name,
		"--profile-type", in.ProfileType,
		"--bundle", in.BundleID,
		"--certificate", strings.Join(certs, ","),
	}
	if len(in.DeviceIDs) > 0 {
		devices := slices.Clone(in.DeviceIDs)
		slices.Sort(devices)
		args = append(args, "--device", strings.Join(devices, ","))
	}
	args = append(args, "--output", "json")

	var resp struct {
		Data     profileResource `json:"data"`
		Included []resourceRef   `json:"included"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	p := resp.Data.toProfileDetail(resp.Included)
	return &p, nil
}

// DeleteProfile deletes a provisioning profile by ID.
func (c *Client) DeleteProfile(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"profiles", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}

// MerchantID represents an App Store Connect Apple Pay Merchant ID.
type MerchantID struct {
	ID         string
	Identifier string
	Name       string
}

type merchantIDResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Identifier string `json:"identifier"`
		Name       string `json:"name"`
	} `json:"attributes"`
}

func (r *merchantIDResource) toMerchantID() MerchantID {
	return MerchantID{
		ID:         r.ID,
		Identifier: r.Attributes.Identifier,
		Name:       r.Attributes.Name,
	}
}

// GetMerchantID fetches one Merchant ID by resource ID.
func (c *Client) GetMerchantID(ctx context.Context, id string) (*MerchantID, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data merchantIDResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"merchant-ids", "view", "--merchant-id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: merchant id %q", ErrNotFound, id)
	}
	m := resp.Data.toMerchantID()
	return &m, nil
}

// CreateMerchantID registers a new Apple Pay Merchant ID.
func (c *Client) CreateMerchantID(ctx context.Context, identifier, name string) (*MerchantID, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"merchant-ids", "create",
		"--identifier", identifier,
		"--name", name,
		"--output", "json",
	}
	var resp struct {
		Data merchantIDResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	m := resp.Data.toMerchantID()
	return &m, nil
}

// UpdateMerchantID updates an existing Apple Pay Merchant ID's name.
func (c *Client) UpdateMerchantID(ctx context.Context, id, name string) (*MerchantID, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"merchant-ids", "update",
		"--merchant-id", id,
		"--name", name,
		"--output", "json",
	}
	var resp struct {
		Data merchantIDResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	m := resp.Data.toMerchantID()
	return &m, nil
}

// DeleteMerchantID deletes a Merchant ID by resource ID.
func (c *Client) DeleteMerchantID(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"merchant-ids", "delete", "--merchant-id", id, "--confirm", "--output", "json"})
	return err
}

// PassTypeID represents an App Store Connect Wallet Pass Type ID.
type PassTypeID struct {
	ID         string
	Identifier string
	Name       string
}

type passTypeIDResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Identifier string `json:"identifier"`
		Name       string `json:"name"`
	} `json:"attributes"`
}

func (r *passTypeIDResource) toPassTypeID() PassTypeID {
	return PassTypeID{
		ID:         r.ID,
		Identifier: r.Attributes.Identifier,
		Name:       r.Attributes.Name,
	}
}

// GetPassTypeID fetches one Pass Type ID by resource ID.
func (c *Client) GetPassTypeID(ctx context.Context, id string) (*PassTypeID, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data passTypeIDResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"pass-type-ids", "view", "--pass-type-id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: pass type id %q", ErrNotFound, id)
	}
	p := resp.Data.toPassTypeID()
	return &p, nil
}

// CreatePassTypeID registers a new Wallet Pass Type ID.
func (c *Client) CreatePassTypeID(ctx context.Context, identifier, name string) (*PassTypeID, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"pass-type-ids", "create",
		"--identifier", identifier,
		"--name", name,
		"--output", "json",
	}
	var resp struct {
		Data passTypeIDResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	p := resp.Data.toPassTypeID()
	return &p, nil
}

// UpdatePassTypeID updates an existing Wallet Pass Type ID's name.
func (c *Client) UpdatePassTypeID(ctx context.Context, id, name string) (*PassTypeID, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"pass-type-ids", "update",
		"--pass-type-id", id,
		"--name", name,
		"--output", "json",
	}
	var resp struct {
		Data passTypeIDResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	p := resp.Data.toPassTypeID()
	return &p, nil
}

// DeletePassTypeID deletes a Pass Type ID by resource ID.
func (c *Client) DeletePassTypeID(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"pass-type-ids", "delete", "--pass-type-id", id, "--confirm", "--output", "json"})
	return err
}
