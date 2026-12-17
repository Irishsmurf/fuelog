# Fuelog REST API

The Fuelog REST API allows you to interact with your fuel logs, vehicles, maintenance logs, analytics, driver insights, and tax-year expense summaries programmatically. It is a serverless API hosted on Vercel at `/api/rest`.

## Authentication

All requests to the REST API must be authenticated using a Bearer token. You can generate an API token from the "API Access" section on your Profile page within the Fuelog app.

When making a request, include the token in the `Authorization` header:

```http
Authorization: Bearer <your_token_here>
```

Tokens are scoped: `read:logs`, `write:logs`, `read:vehicles`, `write:vehicles`. Reading logs, analytics, or insights requires `read:logs`; reading vehicles, maintenance logs, or maintenance reminders requires `read:vehicles`; reading tax-year expense summaries requires both `read:logs` and `read:vehicles`; creating, updating or deleting requires the matching `write:*` scope. A token without the required scope receives `403 Forbidden`.


## Base URL

```text
https://<your-fuelog-app-domain>/api/rest
```

---

## Logs (`type=logs`)

Manage your fuel logs.

### Get Logs
Retrieve a list of your fuel logs, ordered by newest first.

*   **URL:** `/api/rest?type=logs`
*   **Method:** `GET`
*   **Example (cURL):**
    ```bash
    curl -X GET "https://<your-fuelog-app-domain>/api/rest?type=logs&limit=5" \
      -H "Authorization: Bearer <your_token_here>"
    ```
*   **Query Parameters:**
    *   `limit` (optional): The maximum number of logs to return. Defaults to 100, capped at 500.
    *   `purpose` (optional): Filter logs by trip purpose (`personal`, `business`, `commute`, or `untagged`).
*   **Required Scope:** `read:logs`
*   **Response:**
    ```json
    {
      "logs": [
        {
          "id": "abc123xyz",
          "userId": "user_id_123",
          "timestamp": "2024-03-15T10:00:00.000Z",
          "brand": "Shell",
          "cost": 65.50,
          "distanceKm": 450,
          "fuelAmountLiters": 40.2,
          "vehicleId": "veh_456",
          "purpose": "business"
        }
      ]
    }
    ```

### Create Log
Create a new fuel log entry.

*   **URL:** `/api/rest?type=logs`
*   **Method:** `POST`
*   **Example (cURL):**
    ```bash
    curl -X POST "https://<your-fuelog-app-domain>/api/rest?type=logs" \
      -H "Authorization: Bearer <your_token_here>" \
      -H "Content-Type: application/json" \
      -d '{
        "brand": "Shell",
        "cost": 65.50,
        "distanceKm": 450,
        "fuelAmountLiters": 40.2
      }'
    ```
*   **Required Scope:** `write:logs`
*   **Request Body:**
    *   `brand` (string, required): Filling station brand (1–200 characters).
    *   `cost` (number, required, ≥ 0): Total cost **in your home currency**. The API does not convert currencies; send `originalCost`, `currency` and `exchangeRate` yourself for a foreign-currency fill-up.
    *   `distanceKm` (number, required, ≥ 0): Distance traveled since the last fill-up. The API does not derive it from `odometerKm`.
    *   `fuelAmountLiters` (number, required, > 0): Amount of fuel added.
    *   `timestamp` (string, optional): ISO string date of the fill-up. Defaults to current time.
    *   `currency` (string, optional): 3-letter ISO code of the currency paid (e.g., "USD").
    *   `originalCost` (number, optional): The cost in `currency`.
    *   `exchangeRate` (number, optional, > 0): Units of home currency per 1 unit of `currency`, so `cost = originalCost × exchangeRate`.
    *   `vehicleId` (string, optional): The ID of the associated vehicle.
    *   `odometerKm` (number, optional, ≥ 0): Odometer reading at the fill-up.
    *   `latitude` (number, optional, −90 to 90): GPS latitude.
    *   `longitude` (number, optional, −180 to 180): GPS longitude.
    *   `fillType` (string, optional): `full` (tank filled up) or `partial`. Efficiency is only exact between two full fills.
    *   `missedPrevious` (boolean, optional): `true` if a fill-up before this one was not logged.
    *   `purpose` (string, optional): Trip purpose tag (`personal`, `business`, or `commute`).
*   **Response:** `201 Created`
    ```json
    {
      "id": "new_log_id"
    }
    ```

### Update Log
Update an existing fuel log entry.

*   **URL:** `/api/rest?type=logs&id=<log_id>`
*   **Method:** `PUT` or `PATCH`
*   **Example (cURL):**
    ```bash
    curl -X PATCH "https://<your-fuelog-app-domain>/api/rest?type=logs&id=abc123xyz" \
      -H "Authorization: Bearer <your_token_here>" \
      -H "Content-Type: application/json" \
      -d '{
        "cost": 67.50,
        "fuelAmountLiters": 41.5,
        "purpose": "business"
      }'
    ```
*   **Required Scope:** `write:logs`
*   **Request Body:** Any of the Create Log fields; provide only those you wish to update. Set `"purpose": null` to clear an existing `purpose` tag. Other fields (`id`, `userId`, `stationId`, …) are ignored. A body with no updatable fields returns `400`.
*   **Response:** `200 OK`
    ```json
    {
      "success": true
    }
    ```

### Delete Log
Delete a specific fuel log entry.

*   **URL:** `/api/rest?type=logs&id=<log_id>`
*   **Method:** `DELETE`
*   **Example (cURL):**
    ```bash
    curl -X DELETE "https://<your-fuelog-app-domain>/api/rest?type=logs&id=abc123xyz" \
      -H "Authorization: Bearer <your_token_here>"
    ```
*   **Required Scope:** `write:logs`
*   **Response:** `200 OK`
    ```json
    {
      "success": true
    }
    ```

---

## Vehicles (`type=vehicles`)

Manage the vehicles associated with your account.

### Get Vehicles
Retrieve a list of your vehicles.

*   **URL:** `/api/rest?type=vehicles`
*   **Method:** `GET`
*   **Example (cURL):**
    ```bash
    curl -X GET "https://<your-fuelog-app-domain>/api/rest?type=vehicles" \
      -H "Authorization: Bearer <your_token_here>"
    ```
*   **Query Parameters:**
    *   `includeArchived` (optional): If `"true"`, archived vehicles will be included in the response. Defaults to false.
*   **Required Scope:** `read:vehicles`
*   **Response:**
    ```json
    {
      "vehicles": [
        {
          "id": "veh_456",
          "userId": "user_id_123",
          "name": "My Daily Driver",
          "make": "Volkswagen",
          "model": "Polo",
          "year": "2013",
          "fuelType": "Petrol",
          "isDefault": true,
          "isArchived": false
        }
      ]
    }
    ```

### Create Vehicle
Add a new vehicle to your account.

*   **URL:** `/api/rest?type=vehicles`
*   **Method:** `POST`
*   **Example (cURL):**
    ```bash
    curl -X POST "https://<your-fuelog-app-domain>/api/rest?type=vehicles" \
      -H "Authorization: Bearer <your_token_here>" \
      -H "Content-Type: application/json" \
      -d '{
        "name": "My Daily Driver",
        "make": "Volkswagen",
        "model": "Polo",
        "year": 2013,
        "fuelType": "Petrol"
      }'
    ```
*   **Required Scope:** `write:vehicles`
*   **Request Body:**
    *   `name` (string, required): A nickname for the vehicle.
    *   `make` (string, required): Vehicle manufacturer (e.g., "Ford").
    *   `model` (string, required): Vehicle model (e.g., "Focus").
    *   `year` (number/string, required): Manufacturing year. Stored as a string.
    *   `fuelType` (string, required): One of `Petrol`, `Diesel`, `Hybrid`, `Electric`.
    *   `isDefault` (boolean, optional): Set to `true` to make this the default vehicle. (Will unset any previously default vehicle).
*   **Response:** `201 Created`
    ```json
    {
      "id": "new_vehicle_id"
    }
    ```

### Update Vehicle
Update details for an existing vehicle.

*   **URL:** `/api/rest?type=vehicles&id=<vehicle_id>`
*   **Method:** `PUT` / `PATCH`
*   **Example (cURL):**
    ```bash
    curl -X PUT "https://<your-fuelog-app-domain>/api/rest?type=vehicles&id=veh_456" \
      -H "Authorization: Bearer <your_token_here>" \
      -H "Content-Type: application/json" \
      -d '{
        "name": "Weekend Car",
        "isDefault": false
      }'
    ```
*   **Required Scope:** `write:vehicles`
*   **Request Body:** Any of the Create Vehicle fields, plus `isArchived` (boolean). Setting `isDefault: true` unsets the previous default.
*   **Response:** `200 OK`
    ```json
    {
      "success": true
    }
    ```

### Delete Vehicle
Delete a vehicle from your account. Returns `409 Conflict` if the vehicle still has any fuel or maintenance logs; archive it instead via `PUT` with `{"isArchived": true}`.

*   **URL:** `/api/rest?type=vehicles&id=<vehicle_id>`
*   **Method:** `DELETE`
*   **Example (cURL):**
    ```bash
    curl -X DELETE "https://<your-fuelog-app-domain>/api/rest?type=vehicles&id=veh_456" \
      -H "Authorization: Bearer <your_token_here>"
    ```
*   **Required Scope:** `write:vehicles`
*   **Response:** `200 OK`
    ```json
    {
      "success": true
    }
    ```

---

## Analytics (`type=analytics`)

Retrieve aggregated metrics and fuel efficiency calculations.

### Get Analytics Summary
Get statistics like total spent, average efficiency, and total fuel consumed.

*   **URL:** `/api/rest?type=analytics`
*   **Method:** `GET`
*   **Example (cURL):**
    ```bash
    curl -X GET "https://<your-fuelog-app-domain>/api/rest?type=analytics&startDate=2024-01-01&endDate=2024-12-31" \
      -H "Authorization: Bearer <your_token_here>"
    ```
*   **Query Parameters:**
    *   `vehicleId` (optional): Filter analytics to a specific vehicle.
    *   `startDate` (optional): Filter logs starting from this date (format: `YYYY-MM-DD`, UTC).
    *   `endDate` (optional): Filter logs up to the end of this date (format: `YYYY-MM-DD`, UTC).
*   **Required Scope:** `read:logs`
*   **Response:**
    ```json
    {
      "logCount": 42,
      "totalSpent": 2540.50,
      "homeCurrency": "EUR",
      "totalFuelLiters": 1500.25,
      "totalDistanceKm": 21000,
      "efficiency": {
        "kml": 13.99,
        "l100km": 7.14,
        "mpgUK": 39.54
      },
      "avgCostPerLiter": 1.69,
      "avgCostPerKm": 0.1210,
      "filters": {
        "vehicleId": null,
        "startDate": null,
        "endDate": null
      }
    }
    ```

---

## Driver Intelligence Insights (`type=insights`)

Retrieve computed Driver Intelligence insights across your trailing 365 days of fuel logs, vehicles, stations, and profile budget settings.

### Get Driver Insights
Get end-of-month spend forecast, sustained fuel-efficiency anomaly alerts, next refuel predictions, best-value stations, and canonicalized fuel brand groupings.

*   **URL:** `/api/rest?type=insights`
*   **Method:** `GET`
*   **Example (cURL):**
    ```bash
    curl -X GET "https://<your-fuelog-app-domain>/api/rest?type=insights" \
      -H "Authorization: Bearer <your_token_here>"
    ```
*   **Query Parameters:**
    *   `vehicleId` (optional): Filter insights to logs for a specific vehicle.
*   **Required Scope:** `read:logs`
*   **Response:**
    ```json
    {
      "homeCurrency": "EUR",
      "vehicleId": null,
      "forecast": {
        "mtdSpend": 124.50,
        "projectedTotal": 240.00,
        "dayOfMonth": 15,
        "daysInMonth": 30,
        "dailyBurnRate": 7.70,
        "trailingDailyAvg": 7.20,
        "budget": 250,
        "projectedBudgetRatio": 0.96,
        "status": "caution"
      },
      "anomalies": [
        {
          "vehicleId": "veh_456",
          "vehicleName": "My Daily Driver",
          "baselineKmPerLitre": 16,
          "recentKmPerLitre": 12,
          "dropPercent": 25,
          "sampleCount": 5,
          "latestLogId": "log_99",
          "latestTimestampMs": 1765792800000
        }
      ],
      "refuelPredictions": [
        {
          "vehicleId": "veh_456",
          "vehicleName": "My Daily Driver",
          "predictedAtMs": 1766397600000,
          "daysUntil": 7,
          "isOverdue": false,
          "medianIntervalDays": 10,
          "estimatedCost": 62.00,
          "avgPricePerLitre": 1.65,
          "lastFillMs": 1765533600000
        }
      ],
      "bestValueStations": [
        {
          "key": "station:st_1",
          "label": "Circle K M50",
          "stationId": "st_1",
          "brand": "Circle K",
          "avgPricePerLitre": 1.58,
          "overallAvgPricePerLitre": 1.65,
          "visitCount": 3,
          "savingsPerLitre": 0.07,
          "estimatedMonthlySavings": 8.40
        }
      ],
      "canonicalBrands": [
        {
          "key": "circle k",
          "label": "Circle K",
          "count": 5,
          "variants": ["Circle K", "circle-k"]
        }
      ]
    }
    ```

---

## Maintenance (`type=maintenance`)

Manage vehicle maintenance, service, and ownership cost logs.

### Get Maintenance Logs
Retrieve a list of your maintenance logs, ordered by newest first.

*   **URL:** `/api/rest?type=maintenance`
*   **Method:** `GET`
*   **Example (cURL):**
    ```bash
    curl -X GET "https://<your-fuelog-app-domain>/api/rest?type=maintenance&vehicleId=veh_456&limit=20" \
      -H "Authorization: Bearer <your_token_here>"
    ```
*   **Query Parameters:**
    *   `vehicleId` (optional): Filter maintenance logs to a specific vehicle.
    *   `limit` (optional): The maximum number of records to return. Defaults to 100, capped at 500.
    *   `purpose` (optional): Filter maintenance logs by trip purpose (`personal`, `business`, `commute`, or `untagged`).
*   **Required Scope:** `read:vehicles`
*   **Response:**
    ```json
    {
      "maintenance": [
        {
          "id": "maint_123",
          "userId": "user_id_123",
          "vehicleId": "veh_456",
          "category": "oil_change",
          "title": "Annual Oil & Filter Service",
          "cost": 95.00,
          "homeCurrency": "EUR",
          "odometerKm": 52000,
          "nextDueOdometerKm": 62000,
          "nextDueDate": "2027-06-15T00:00:00.000Z",
          "provider": "Main Street Garage",
          "location": "Dublin",
          "providerUrl": "https://maps.google.com/?q=Main+Street+Garage",
          "notes": "5W-30 synthetic",
          "purpose": "business",
          "timestamp": "2026-06-15T10:00:00.000Z"
        }
      ]
    }
    ```

### Create Maintenance Log
Create a new vehicle maintenance log entry. The referenced `vehicleId` must belong to the authenticated user.

*   **URL:** `/api/rest?type=maintenance`
*   **Method:** `POST`
*   **Example (cURL):**
    ```bash
    curl -X POST "https://<your-fuelog-app-domain>/api/rest?type=maintenance" \
      -H "Authorization: Bearer <your_token_here>" \
      -H "Content-Type: application/json" \
      -d '{
        "vehicleId": "veh_456",
        "category": "oil_change",
        "title": "Annual Oil & Filter Service",
        "cost": 95.00,
        "odometerKm": 52000,
        "nextDueOdometerKm": 62000,
        "nextDueDate": "2027-06-15T00:00:00Z",
        "provider": "Main Street Garage"
      }'
    ```
*   **Required Scope:** `write:vehicles`
*   **Request Body:**
    *   `vehicleId` (string, required): ID of an owned vehicle (1–128 characters).
    *   `category` (string, required): One of `oil_change`, `tyres`, `brakes`, `service`, `inspection`, `battery`, `insurance`, `tax`, `repair`, `upkeep`, `accessories`, `other`.
    *   `title` (string, required): Short title (1–200 characters).
    *   `cost` (number, required, ≥ 0): Total cost **in your home currency**.
    *   `timestamp` (string, optional): ISO 8601 date of the maintenance event. Defaults to current time.
    *   `currency` (string, optional): 3-letter ISO code of the currency paid (e.g., `"GBP"`).
    *   `originalCost` (number, optional, ≥ 0): Cost in `currency`.
    *   `exchangeRate` (number, optional, > 0): Units of home currency per 1 unit of `currency`.
    *   `odometerKm` (number, optional, ≥ 0): Odometer reading at service.
    *   `nextDueOdometerKm` (number, optional, ≥ 0): Target odometer reading for next service reminder.
    *   `nextDueDate` (string, optional): ISO 8601 date for next service reminder.
    *   `provider` (string, optional, ≤ 200 characters): Garage or provider name.
    *   `location` (string, optional, ≤ 200 characters): Town, suburb, or area of the provider.
    *   `providerUrl` (string, optional, ≤ 1000 characters): Valid `http://` or `https://` website or Google Maps link.
    *   `notes` (string, optional, ≤ 2000 characters): Additional notes.
    *   `purpose` (string, optional): Trip purpose tag (`personal`, `business`, or `commute`).
*   **Response:** `201 Created`
    ```json
    {
      "id": "new_maintenance_id"
    }
    ```

### Update Maintenance Log
Update an existing maintenance log entry.

*   **URL:** `/api/rest?type=maintenance&id=<maintenance_id>`
*   **Method:** `PUT` or `PATCH`
*   **Example (cURL):**
    ```bash
    curl -X PATCH "https://<your-fuelog-app-domain>/api/rest?type=maintenance&id=maint_123" \
      -H "Authorization: Bearer <your_token_here>" \
      -H "Content-Type: application/json" \
      -d '{
        "cost": 105.00,
        "nextDueOdometerKm": 65000,
        "purpose": "business"
      }'
    ```
*   **Required Scope:** `write:vehicles`
*   **Request Body:** Any subset of the Create Maintenance Log fields. Pass `null` to clear optional fields (`odometerKm`, `nextDueOdometerKm`, `nextDueDate`, `provider`, `location`, `providerUrl`, `notes`, `purpose`). Empty bodies or unknown-only payloads return `400`. Reassigning `vehicleId` verifies ownership of the target vehicle.
*   **Response:** `200 OK`
    ```json
    {
      "success": true
    }
    ```

### Delete Maintenance Log
Delete a specific maintenance log entry.

*   **URL:** `/api/rest?type=maintenance&id=<maintenance_id>`
*   **Method:** `DELETE`
*   **Example (cURL):**
    ```bash
    curl -X DELETE "https://<your-fuelog-app-domain>/api/rest?type=maintenance&id=maint_123" \
      -H "Authorization: Bearer <your_token_here>"
    ```
*   **Required Scope:** `write:vehicles`
*   **Response:** `200 OK`
    ```json
    {
      "success": true
    }
    ```

---

## Maintenance Reminders (`type=maintenance_reminders`)

Evaluate upcoming, due-soon, and overdue maintenance reminders from your latest maintenance logs per `(vehicleId, category)` and the latest recorded odometer per vehicle across fuel and maintenance logs.

### Get Maintenance Reminders
Retrieve evaluated maintenance reminders sorted by urgency (`overdue`, `due_soon`, `upcoming`).

*   **URL:** `/api/rest?type=maintenance_reminders`
*   **Method:** `GET`
*   **Example (cURL):**
    ```bash
    curl -X GET "https://<your-fuelog-app-domain>/api/rest?type=maintenance_reminders&vehicleId=veh_456" \
      -H "Authorization: Bearer <your_token_here>"
    ```
*   **Query Parameters:**
    *   `vehicleId` (optional): Filter reminders to a specific vehicle.
*   **Required Scope:** `read:vehicles`
*   **Response:**
    ```json
    {
      "reminders": [
        {
          "recordId": "maint_123",
          "vehicleId": "veh_456",
          "category": "oil_change",
          "title": "Annual Oil & Filter Service",
          "status": "due_soon",
          "lastServiceMs": 1781517600000,
          "nextDueOdometerKm": 62000,
          "kmRemaining": 500,
          "nextDueDateMs": 1813017600000,
          "daysRemaining": 45,
          "triggerReason": "odometer"
        }
      ],
      "count": 1
    }
    ```

---

## Tax-Year Expenses (`type=expenses`)

Retrieve an accountant-ready UTC calendar-year expense summary combining fuel and maintenance logs, grouped by trip purpose, vehicle, and month, or download it as a CSV spreadsheet.

### Get Tax-Year Expense Summary / CSV Export
Get aggregated fuel and maintenance expenses for a UTC calendar year, optionally filtered by vehicle and trip purpose.

*   **URL:** `/api/rest?type=expenses`
*   **Method:** `GET`
*   **Example (cURL — JSON):**
    ```bash
    curl -X GET "https://<your-fuelog-app-domain>/api/rest?type=expenses&year=2026&purpose=business" \
      -H "Authorization: Bearer <your_token_here>"
    ```
*   **Example (cURL — CSV Export):**
    ```bash
    curl -X GET "https://<your-fuelog-app-domain>/api/rest?type=expenses&year=2026&format=csv&distanceUnit=km" \
      -H "Authorization: Bearer <your_token_here>" \
      -o fuelog-expenses-2026.csv
    ```
*   **Query Parameters:**
    *   `year` (optional): UTC calendar year integer between `1970` and `2100`. Defaults to the current UTC year.
    *   `vehicleId` (optional): Limit summary to a specific vehicle ID.
    *   `purpose` (optional): Filter by `all` (default), `personal`, `business`, `commute`, or `untagged`.
    *   `format` (optional): `json` (default) or `csv`. When `csv`, responds with `Content-Type: text/csv; charset=utf-8` and `Content-Disposition: attachment; filename="fuelog-expenses-<year>.csv"`.
    *   `distanceUnit` (optional): `km` or `mi` for CSV `Distance` and `DistanceUnit` columns. Defaults to your profile `distanceUnit` (or `km`).
*   **Required Scope:** `read:logs` and `read:vehicles`
*   **Response (`format=json`):** `200 OK`
    ```json
    {
      "year": 2026,
      "homeCurrency": "EUR",
      "currencies": ["EUR"],
      "mixedCurrencies": false,
      "vehicleId": null,
      "purposeFilter": "business",
      "entryCount": 2,
      "fuelCount": 1,
      "maintenanceCount": 1,
      "totalCost": 160.5,
      "fuelCost": 65.5,
      "maintenanceCost": 95.0,
      "totalDistanceKm": 450,
      "totalLiters": 40.2,
      "byPurpose": [
        {
          "purpose": "business",
          "fuelCount": 1,
          "maintenanceCount": 1,
          "entryCount": 2,
          "totalCost": 160.5,
          "fuelCost": 65.5,
          "maintenanceCost": 95.0,
          "distanceKm": 450,
          "liters": 40.2
        }
      ],
      "byVehicle": [
        {
          "vehicleId": "veh_456",
          "vehicleName": "My Daily Driver",
          "fuelCount": 1,
          "maintenanceCount": 1,
          "entryCount": 2,
          "totalCost": 160.5,
          "fuelCost": 65.5,
          "maintenanceCost": 95.0,
          "distanceKm": 450,
          "liters": 40.2
        }
      ],
      "byMonth": [
        {
          "month": "2026-03",
          "entryCount": 1,
          "totalCost": 65.5,
          "fuelCost": 65.5,
          "maintenanceCost": 0,
          "distanceKm": 450,
          "liters": 40.2
        },
        {
          "month": "2026-06",
          "entryCount": 1,
          "totalCost": 95.0,
          "fuelCost": 0,
          "maintenanceCost": 95.0,
          "distanceKm": 0,
          "liters": 0
        }
      ],
      "entries": [
        {
          "id": "abc123xyz",
          "kind": "fuel",
          "dateIso": "2026-03-15",
          "timestampMs": 1773568800000,
          "vehicleId": "veh_456",
          "vehicleName": "My Daily Driver",
          "purpose": "business",
          "categoryOrBrand": "Shell",
          "cost": 65.5,
          "homeCurrency": "EUR",
          "distanceKm": 450,
          "fuelAmountLiters": 40.2
        }
      ]
    }
    ```

---

## Error Codes

*   `400 Bad Request`: Missing required parameters, invalid JSON payload, unsupported `type`, invalid document ID, unowned `vehicleId`, or a body that fails validation (wrong types, out-of-range values, invalid dates). The `error` message names the offending fields. Only documented fields are written; anything else in the body (e.g. `userId`, `stationId`) is ignored.
*   `401 Unauthorized`: Missing or invalid `Authorization` header. Token might be revoked.
*   `403 Forbidden`: Token does not have the required scope for the action.
*   `404 Not Found`: The requested log, maintenance record, or vehicle does not exist, or does not belong to the user.
*   `409 Conflict`: The vehicle still has fuel or maintenance logs and cannot be deleted (archive it instead).
*   `500 Internal Server Error`: An unexpected error occurred on the server.