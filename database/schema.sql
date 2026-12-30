
-- ==========================================
-- VELOCITYTRACKER DATABASE
-- ==========================================

-- 1. USERS
CREATE TABLE users (
    user_id SERIAL PRIMARY KEY,
    full_name VARCHAR(100) NOT NULL,
    email VARCHAR(150) UNIQUE NOT NULL,
    phone VARCHAR(20) UNIQUE,
    password_hash TEXT NOT NULL,
    role VARCHAR(20) NOT NULL
        CHECK (role IN ('RIDER', 'DRIVER', 'TICKETER', 'ADMIN')),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 2. BUSES
CREATE TABLE buses (
    bus_id SERIAL PRIMARY KEY,
    vehicle_code VARCHAR(20) UNIQUE NOT NULL,
    plate_number VARCHAR(30) UNIQUE NOT NULL,
    status VARCHAR(20) DEFAULT 'AVAILABLE'
        CHECK (status IN ('AVAILABLE', 'ON_TRIP', 'MAINTENANCE', 'INACTIVE'))
);

-- 3. ROUTES
CREATE TABLE routes (
    route_id SERIAL PRIMARY KEY,
    route_code VARCHAR(20) UNIQUE NOT NULL,
    route_name VARCHAR(100) NOT NULL,
    direction VARCHAR(30)
);

-- 4. STOPS
CREATE TABLE stops (
    stop_id SERIAL PRIMARY KEY,
    stop_name VARCHAR(100) NOT NULL,
    latitude DECIMAL(9,6) NOT NULL,
    longitude DECIMAL(9,6) NOT NULL
);

-- 5. ROUTE_STOPS
-- Connects routes with their stops.
CREATE TABLE route_stops (
    route_id INT NOT NULL,
    stop_id INT NOT NULL,
    stop_sequence INT NOT NULL,

    PRIMARY KEY (route_id, stop_sequence),

    FOREIGN KEY (route_id)
        REFERENCES routes(route_id),

    FOREIGN KEY (stop_id)
        REFERENCES stops(stop_id),

    UNIQUE (route_id, stop_id)
);

-- 6. TRIPS
CREATE TABLE trips (
    trip_id SERIAL PRIMARY KEY,

    bus_id INT NOT NULL,
    route_id INT NOT NULL,
    driver_user_id INT NOT NULL,
    ticketer_user_id INT,

    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ended_at TIMESTAMP,

    status VARCHAR(20) DEFAULT 'SCHEDULED'
        CHECK (status IN ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),

    FOREIGN KEY (bus_id)
        REFERENCES buses(bus_id),

    FOREIGN KEY (route_id)
        REFERENCES routes(route_id),

    FOREIGN KEY (driver_user_id)
        REFERENCES users(user_id),

    FOREIGN KEY (ticketer_user_id)
        REFERENCES users(user_id)
);

-- 7. BUS_LOCATIONS
-- Stores GPS updates during trips.
CREATE TABLE bus_locations (
    location_id BIGSERIAL PRIMARY KEY,

    trip_id INT NOT NULL,
    latitude DECIMAL(9,6) NOT NULL,
    longitude DECIMAL(9,6) NOT NULL,

    speed DECIMAL(6,2),
    recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (trip_id)
        REFERENCES trips(trip_id)
        ON DELETE CASCADE
);

-- 8. FAVORITE_ROUTES
CREATE TABLE favorite_routes (
    user_id INT NOT NULL,
    route_id INT NOT NULL,

    PRIMARY KEY (user_id, route_id),

    FOREIGN KEY (user_id)
        REFERENCES users(user_id)
        ON DELETE CASCADE,

    FOREIGN KEY (route_id)
        REFERENCES routes(route_id)
        ON DELETE CASCADE
);

-- 9. FAVORITE_STOPS
CREATE TABLE favorite_stops (
    user_id INT NOT NULL,
    stop_id INT NOT NULL,

    PRIMARY KEY (user_id, stop_id),

    FOREIGN KEY (user_id)
        REFERENCES users(user_id)
        ON DELETE CASCADE,

    FOREIGN KEY (stop_id)
        REFERENCES stops(stop_id)
        ON DELETE CASCADE
);

-- ==========================================
-- INDEXES FOR COMMON SEARCHES
-- ==========================================

CREATE INDEX idx_trips_bus ON trips(bus_id);
CREATE INDEX idx_trips_route ON trips(route_id);
CREATE INDEX idx_locations_trip_time
    ON bus_locations(trip_id, recorded_at DESC);
CREATE INDEX idx_route_stops_stop ON route_stops(stop_id);
