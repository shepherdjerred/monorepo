import { competitionFormOptions } from "#src/lib/competitions/competition-form-defaults.ts";
import { getAllSeasons } from "@scout-for-lol/data";
import {
  Field,
  FieldError,
  FormSection,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import { competitionResetNotice } from "#src/lib/competitions/competition-form-state.ts";
import { ChampionCombobox } from "#src/components/match/champion-combobox.tsx";
import {
  COMPETITION_CRITERIA_OPTIONS,
  RANKED_COMPETITION_QUEUES,
  criteriaForGameVariant,
  isRankCriterion,
  queueOptionsForVariant,
} from "#src/lib/competitions/criteria-options.ts";
import { CompetitionQueueFields } from "#src/components/competition/competition-queue-fields.tsx";
import { TimezoneSelect } from "#src/components/timezone-select.tsx";
import {
  fieldErrorMessage,
  withScoutForm,
} from "#src/components/semantic-form.tsx";

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeZone: "America/Los_Angeles",
});

/** When a competition runs: fixed once it has started. */
export const CompetitionScheduleFields = withScoutForm({
  ...competitionFormOptions,
  render: function CompetitionScheduleFieldsContent(props) {
    const { form } = props;
    const now = new Date();
    const seasons = getAllSeasons().filter((season) => season.endDate >= now);

    return (
      <FormSection legend="Schedule">
        <form.AppField name="dates.mode">
          {(field) => (
            <field.NativeSelectField
              id="competition-dates-mode"
              label="Schedule type"
              options={[
                { value: "FIXED_DATES", label: "Fixed dates" },
                { value: "SEASON", label: "League season dates" },
              ]}
              required
            />
          )}
        </form.AppField>
        <form.Subscribe selector={(state) => state.values.dates.mode}>
          {(mode) =>
            mode === "FIXED_DATES" ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <form.AppField name="dates.startDate">
                    {(field) => (
                      <field.TextField
                        id="competition-start"
                        label="Start date"
                        type="date"
                        required
                      />
                    )}
                  </form.AppField>
                  <form.AppField name="dates.endDate">
                    {(field) => (
                      <field.TextField
                        id="competition-end"
                        label="End date"
                        type="date"
                        required
                      />
                    )}
                  </form.AppField>
                </div>
                <form.Subscribe
                  selector={(state) =>
                    competitionResetNotice({
                      criteriaType: state.values.criteria.criteriaType,
                      dates: state.values.dates,
                      timezone: state.values.analysisTimezone,
                    })
                  }
                >
                  {(notice) =>
                    notice === null ? null : (
                      <p role="status" className="m-0 text-sm text-scout-ink">
                        {notice}
                      </p>
                    )
                  }
                </form.Subscribe>
                <form.AppField name="analysisTimezone">
                  {(field) => {
                    const error = field.state.meta.isTouched
                      ? fieldErrorMessage(field.state.meta.errors)
                      : undefined;
                    return (
                      <Field>
                        <Label htmlFor="competition-timezone">
                          Competition timezone
                        </Label>
                        <TimezoneSelect
                          plain
                          id="competition-timezone"
                          name={field.name}
                          value={field.state.value}
                          onChange={field.handleChange}
                          onBlur={field.handleBlur}
                          required
                          {...(error === undefined
                            ? {}
                            : {
                                ariaInvalid: true,
                                ariaDescribedBy: "competition-timezone-error",
                              })}
                        />
                        {error === undefined ? null : (
                          <FieldError id="competition-timezone-error">
                            {error}
                          </FieldError>
                        )}
                      </Field>
                    );
                  }}
                </form.AppField>
              </>
            ) : (
              <form.AppField name="dates.seasonId">
                {(field) => (
                  <field.NativeSelectField
                    id="competition-season"
                    label="Season"
                    placeholder="Pick a season"
                    options={seasons.map((season) => ({
                      value: season.id,
                      label: `${season.displayName} (${dateFormatter.format(
                        season.startDate,
                      )} to ${dateFormatter.format(season.endDate)})`,
                    }))}
                    required
                  />
                )}
              </form.AppField>
            )
          }
        </form.Subscribe>
      </FormSection>
    );
  },
});

/** How a competition is scored: fixed once it has started. */
export const CompetitionRankingFields = withScoutForm({
  ...competitionFormOptions,
  render: function CompetitionRankingFieldsContent(props) {
    const { form } = props;

    return (
      <FormSection legend="Ranking criteria">
        <form.AppField name="gameVariant">
          {(field) => (
            <field.NativeSelectField
              id="competition-game-variant"
              label="Game version"
              options={[
                { value: "MODERN", label: "Modern League" },
                { value: "CLASSIC", label: "League Classic" },
              ]}
              onValueChange={(value) => {
                if (value === "MODERN" || value === "CLASSIC") {
                  form.setFieldValue(
                    "criteria",
                    criteriaForGameVariant(form.state.values.criteria, value),
                  );
                }
              }}
              required
            />
          )}
        </form.AppField>
        <form.Subscribe
          selector={(state) => ({
            gameVariant: state.values.gameVariant,
            criteriaType: state.values.criteria.criteriaType,
            queues: state.values.criteria.queues,
          })}
        >
          {({ gameVariant, criteriaType, queues }) => {
            const criteriaOptions =
              gameVariant === "CLASSIC"
                ? COMPETITION_CRITERIA_OPTIONS.filter(
                    (option) => !isRankCriterion(option.value),
                  )
                : COMPETITION_CRITERIA_OPTIONS;
            const options = isRankCriterion(criteriaType)
              ? RANKED_COMPETITION_QUEUES
              : queueOptionsForVariant(gameVariant);
            return (
              <>
                <form.AppField name="criteria.criteriaType">
                  {(field) => (
                    <field.NativeSelectField
                      id="criteria-type"
                      label="Criteria"
                      options={criteriaOptions}
                      required
                    />
                  )}
                </form.AppField>
                {criteriaType === "MOST_WINS_CHAMPION" ? (
                  <form.AppField name="criteria.championId">
                    {(field) => {
                      const error = field.state.meta.isTouched
                        ? fieldErrorMessage(field.state.meta.errors)
                        : undefined;
                      return (
                        <Field>
                          <Label htmlFor="criteria-champion">Champion</Label>
                          <ChampionCombobox
                            id="criteria-champion"
                            name={field.name}
                            value={field.state.value}
                            gameVariant={gameVariant}
                            onChange={field.handleChange}
                            required
                            {...(error === undefined
                              ? {}
                              : {
                                  ariaInvalid: true,
                                  ariaDescribedBy: "criteria-champion-error",
                                })}
                          />
                          {error === undefined ? null : (
                            <FieldError id="criteria-champion-error">
                              {error}
                            </FieldError>
                          )}
                        </Field>
                      );
                    }}
                  </form.AppField>
                ) : null}
                {criteriaType === "HIGHEST_WIN_RATE" ? (
                  <form.AppField name="criteria.minGames">
                    {(field) => (
                      <field.TextField
                        id="criteria-min-games"
                        label="Minimum games"
                        type="number"
                        inputMode="numeric"
                        min={1}
                        step={1}
                        required
                      />
                    )}
                  </form.AppField>
                ) : null}
                <form.AppField name="criteria.queues">
                  {(field) => {
                    const error = field.state.meta.isTouched
                      ? fieldErrorMessage(field.state.meta.errors)
                      : undefined;
                    return (
                      <CompetitionQueueFields
                        name={field.name}
                        value={field.state.value}
                        options={options}
                        error={error}
                        onBlur={field.handleBlur}
                        onChange={field.handleChange}
                      />
                    );
                  }}
                </form.AppField>
                {isRankCriterion(criteriaType) && queues.length > 1 ? (
                  <form.AppField name="criteria.aggregation">
                    {(field) => (
                      <field.NativeSelectField
                        id="criteria-aggregation"
                        label="Rank scoring"
                        options={[
                          { value: "MAX", label: "Best selected rank" },
                          { value: "SUM", label: "Combined ranks" },
                        ]}
                        required
                      />
                    )}
                  </form.AppField>
                ) : null}
              </>
            );
          }}
        </form.Subscribe>
      </FormSection>
    );
  },
});
